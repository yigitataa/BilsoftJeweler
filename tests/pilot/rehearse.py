"""Run the isolated step 15 pilot, backup/restore and rollback checks."""

import argparse
import base64
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
import re
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from urllib.error import URLError
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / name) for name in ("tests", "tests/e2e", "tests/integration")]
from panel_fixture import BUSINESS_ADMIN, PanelProvider, panel_fixture, refresh_commerce_rates
from local_ports import API_PORT, WEB_PORT, prepare_ports
from postgres_cash import start as start_cash
from postgres_e_documents import CUSTOMER, ISSUER
from postgres_inventory import call as inventory, seed_legacy_stock
from postgres_pricing import APP_ROLE, MIGRATION_ROLE, TESTS, Blocked, Cluster, equal, http, utc_now
from postgres_stock_operations import fixtures as stock_fixtures, ops as stock_ops
from run_price_screens import web_server
from verify import Run

STOCK_MIGRATION = "db/migrations/018_stock_operations.sql"
TABLES = (
    "pricing.branch", "pricing.branch_membership", "inventory.product", "inventory.piece", "inventory.stock_movement",
    "accounts.party", "accounts.entry", "accounts.purchase", "accounts.purchase_document", "accounts.purchase_document_line",
    "sales.sale", "sales.sale_line", "sales.payment", "sales.refund", "cash.register_day", "cash.movement", "cash.fx_movement",
    "gold.receipt", "gold.movement", "documents.outgoing", "stock_ops.import_package", "stock_ops.import_line",
)


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8")


def digest(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else hashlib.sha256(handle.read()).hexdigest()


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


@contextmanager
def cluster(prefix):
    with tempfile.TemporaryDirectory(prefix=prefix, dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            yield db
        finally:
            db.control("stop", check=False)


def private(db, output, command, label, *, timeout=35):
    print(shlex.join(str(arg) for arg in command), flush=True)
    started = time.monotonic()
    result = subprocess.run(command, cwd=ROOT, env=db.env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            timeout=timeout, text=True, check=False)
    elapsed = round(time.monotonic() - started, 3)
    (output / f"{label}.log").write_text(result.stdout, encoding="utf-8")
    print(f"{label} · çıkış {result.returncode} · {elapsed:.3f} sn", flush=True)
    result.check_returncode()
    return elapsed, result.stdout


def backup(db, output, stem):
    archive = output / f"{stem}.dump"
    with subprocess.Popen(db.psql(), cwd=ROOT, env=db.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True) as snapshot:
        try:
            snapshot.stdin.write("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n")
            snapshot.stdin.write("SELECT pg_export_snapshot(), transaction_timestamp(), pg_current_wal_lsn();\n")
            snapshot.stdin.flush()
            token, captured, wal = snapshot.stdout.readline().strip().split("|")
            command = ("pg_dump", "--format=custom", "--no-password", f"--snapshot={token}",
                       "-h", str(db.directory), "-p", "55432", "-U", db.admin, "-d", "pricing_test", "-f", str(archive))
            elapsed, _ = private(db, output, command, f"{stem}-dump")
        finally:
            snapshot.stdin.write("ROLLBACK;\n\\q\n")
            snapshot.stdin.flush()
            snapshot.wait(timeout=8)
    archive.chmod(0o600)
    meta = {"snapshotAt": captured, "walMarker": wal, "finishedAtUtc": now(), "seconds": elapsed,
            "bytes": archive.stat().st_size, "sha256": digest(archive), "archive": archive.name}
    write(output / f"{stem}.json", meta)
    print(f"Yedek anı {captured}, süre {elapsed:.3f} sn, boyut {meta['bytes']} bayt, SHA-256 {meta['sha256']}", flush=True)
    return meta


def restore(db, output, archive, label):
    equal("Hedef veritabanı boş", "0", db.sql("""
        SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')
        """))
    command = ("pg_restore", "--exit-on-error", "--single-transaction", "--no-password",
               "-h", str(db.directory), "-p", "55432", "-U", db.admin, "-d", "pricing_test", str(archive))
    started = now()
    elapsed, _ = private(db, output, command, label)
    return {"startedAtUtc": started, "finishedAtUtc": now(), "seconds": elapsed}


def rows(db, tables=TABLES):
    result = {}
    for table in tables:
        result[table] = json.loads(db.sql(f"""
            SELECT COALESCE(jsonb_agg(to_jsonb(item) ORDER BY to_jsonb(item)::text), '[]'::jsonb) FROM {table} AS item
            """, role=MIGRATION_ROLE))
    return result


def catalog(output):
    migrations = sorted((ROOT / "db/migrations").glob("*.sql"))
    equal("Migration zinciri 001–021", list(range(1, 22)), [int(item.name.split("_")[0]) for item in migrations])
    equal("Son migration", "db/migrations/021_price_stream.sql", str(migrations[-1].relative_to(ROOT)))
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    base = subprocess.check_output(["git", "rev-parse", "origin/main"], cwd=ROOT, text=True).strip()
    write(output / "source.json", {"head": head, "tracking": base,
        "migrations": [{"file": str(item.relative_to(ROOT)), "sha256": digest(item)} for item in migrations]})
    print(f"HEAD {head} · origin/main {base}", flush=True)


def prerequisite_inventory(output):
    # Report the presence of known keys only. Values never enter process output.
    known = ("PILOT_STAGING_URL", "STAGING_URL", "PANEL_ORIGIN", "PANEL_OIDC_ISSUER", "PANEL_OIDC_CLIENT_ID",
             "Authentication__Authority", "Authentication__Audience", "GoldApi__ApiKey", "IZIBIZ_TEST_URL",
             "PILOT_ALERT_URL", "PILOT_BACKUP_SCHEDULE")
    configured = {key: bool(os.environ.get(key)) for key in known}
    dot_env = ROOT / ".env"
    if dot_env.is_file():
        for line in dot_env.read_text(encoding="utf-8").splitlines():
            entry = re.match(r"^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=(.*)$", line)
            if entry and entry[1] in configured:
                configured[entry[1]] |= bool(entry[2].strip().strip("'\""))
    listing = subprocess.check_output(["git", "ls-files"], cwd=ROOT, text=True).splitlines()
    deployment = [name for name in listing if re.search(r"(^|/)(staging|deploy|deployment|terraform|k8s|cron)([./_-]|$)", name)]
    workflows = [name for name in listing if name.startswith(".github/workflows/")]
    print(json.dumps({"configurationPresent": configured, "deploymentPaths": deployment, "workflows": workflows},
                     ensure_ascii=False, sort_keys=True), flush=True)
    write(output / "prerequisites.json", {"configurationPresent": configured, "deploymentPaths": deployment, "workflows": workflows})


def endpoints(api, provider):
    headers = {"Authorization": f"Bearer {provider.jwt(BUSINESS_ADMIN)}"}

    def request(path, expected=200, data=None, branch=1):
        full = f"/api/v1/admin/branches/{branch}{path}" if branch else path
        return http(api, full, expected, headers=headers, method="GET" if data is None else "POST", body=data)

    return request


def terminal_run(output, *, standard_ports=False):
    ports = (WEB_PORT, API_PORT) if standard_ports else None
    if ports:
        prepare_ports(ports)
    with tempfile.TemporaryDirectory(prefix="bkp-pilot-", dir="/tmp") as directory:
        control = Path(directory)
        with panel_fixture(directory, web_server, ports=ports, store_day=True, documents=True) as (db, _, api, web):
            print(f"Web {web}, API {api}", flush=True)
            http(api, "/health/live", 200, {"status": "ok"})
            http(api, "/health/ready", 200, {"status": "ready"})
            refresh_commerce_rates(db)
            env = os.environ | {"WEB_BASE_URL": web, "PILOT_OUTPUT": str(output), "PILOT_CONTROL": directory,
                                "PILOT_BILLING": json.dumps({"issuer": ISSUER, "customer": CUSTOMER})}
            command = ("node", "tests/pilot/terminals.mjs")
            print(shlex.join(command), flush=True)
            with subprocess.Popen(command, cwd=ROOT, env=env) as browser:
                stages = iter((("start-rate", 5000, -75), ("advance-rate", 5100, -70), ("resume-rate", 5200, -1)))
                stage = next(stages, None)
                deadline = time.monotonic() + 125
                try:
                    while browser.poll() is None:
                        if time.monotonic() > deadline:
                            raise TimeoutError("Çoklu terminal süresi aşıldı.")
                        if stage is not None and (control / stage[0]).exists():
                            name, amount, age = stage
                            db.seed_rate(amount=amount, observed=utc_now(age), publication=("start-rate", "advance-rate", "resume-rate").index(name) + 1)
                            stage = next(stages, None)
                        time.sleep(.1)
                    if browser.returncode != 0:
                        raise AssertionError(f"Chrome komutu çıkış {browser.returncode}")
                    assert stage is None
                finally:
                    if browser.poll() is None:
                        browser.terminate()
                        browser.wait(timeout=8)
            snapshot = rows(db)
            equal("Kalıcı satış, stok çıkışı, nakit satış", [2, 2, 1], [
                len(snapshot["sales.sale"]), sum(item["kind"] == "sold" for item in snapshot["inventory.stock_movement"]),
                sum(item["kind"] == "sale_cash" for item in snapshot["cash.movement"])])
            write(output / "source-rows.json", snapshot)
            backup(db, output, "pilot")


def check_archive(output):
    meta = json.loads((output / "pilot.json").read_text())
    archive = output / meta["archive"]
    equal("Yedek özeti", meta["sha256"], digest(archive))
    command = ["pg_restore", "--list", str(archive)]
    print(shlex.join(command))
    listing = subprocess.check_output(command, text=True, cwd=ROOT, timeout=15)
    equal("Arşivde kasa, stok ve yetki tabloları", True,
          all(name in listing for name in ("TABLE DATA cash register_day", "TABLE DATA inventory piece", "TABLE DATA pricing branch_membership")))
    print(f"Arşiv {meta['snapshotAt']} anına ait, {meta['seconds']:.3f} sn.")


def restored_api(db, output, refs):
    with PanelProvider(db.directory, "http://127.0.0.1:3000", roles=True, store_day=True, short_lifetime=10).serve() as provider:
        db.env.update(PanelFixture__Issuer=provider.issuer, PanelFixture__SigningKey=base64.b64encode(provider.key).decode(),
                      Documents__SyntheticEnabled="false", GoldApi__ApiKey="")
        before = db.sql("SELECT count(*) FROM pricing.rate_snapshot")
        with db.api(panel_fixture=True) as (api, _):
            http(api, "/health/live", 200)
            http(api, "/health/ready", 200)
            request = endpoints(api, provider)
            branches = request("/api/v1/admin/branches", branch=None)
            equal("Geri yüklenen erişim listesi", ["demo", "demo-a-ek"], sorted(item["slug"] for item in branches))
            request("/store-day", 404, branch=2)
            report = request(f"/reports/cash?period=daily&from={refs['day']}")["data"]
            day = report["days"][0]["day"]
            equal("Geri dönen kasa tutarı ve sayım", [refs["cashDay"], "1550.00", "1550.00", "0.00"],
                  [day["id"], day["expectedCash"], day["countedCash"], day["difference"]])
            equal("Geri dönen döviz ve altın", {"USD": "25.00", "EUR": "0.00", "FINE_GRAM": "1.875000"},
                  {item["unit"]: item["closing"] for item in report["balances"]})
            cards = [request(f"/accounts/parties/{refs[kind]}") for kind in ("customer", "supplier")]
            equal("Cari birimler", [["1250.00", "1.250000"], ["2400.00", "2.500000"]],
                  [[card["balanceTry"], card["balanceFineGrams"]] for card in cards])
            pieces = request("/inventory")["pieces"]
            equal("Geri dönen barkodlar ve satılabilir parça", [sorted(refs["barcodes"]), [refs["barcodes"][1]]],
                  [sorted(item["barcode"] for item in pieces), [item["barcode"] for item in pieces if item["available"]]])
            original = request(f"/sales/{refs['secondSale']}")
            equal("İade özgün satışa bağlı", refs["refund"], original["refund"]["id"])
            edition = request(f"/documents/sales/{refs['firstSale']}")
            equal("Test belgesi geri geldi ve yazım kapalı", [False, refs["document"], "sent"],
                  [edition["testEnabled"], edition["document"]["id"], edition["document"]["state"]])
            equal("Geri yüklenen kopyada belge gönderim engeli", "provider_disabled",
                  request(f"/documents/sales/{refs['firstSale']}", 409, {"action": "send"})["status"])
        equal("Altın kur kaynağı çalışmadı ve snapshot sayısı sabit", before, db.sql("SELECT count(*) FROM pricing.rate_snapshot"))
        (output / "restored-api.log").write_text((db.directory / "api.log").read_text(), encoding="utf-8")


def roles(db):
    equal("Uygulama rolü sahip değil, DDL/BYPASSRLS yok", "bilsoft_app|f|f|f", db.sql("""
        SELECT current_user, rolsuper, rolbypassrls, has_schema_privilege('inventory','CREATE')
        FROM pg_roles WHERE rolname = current_user
        """, role=APP_ROLE))
    equal("Migration tablo sahibi", "bilsoft_migration", db.sql("SELECT tableowner FROM pg_tables WHERE schemaname='inventory' AND tablename='piece'"))
    blocked = db.sql("CREATE TABLE inventory.pilot_forbidden(id integer)", role=APP_ROLE, check=False)
    equal("Uygulama rolü DDL reddi", True, blocked.returncode != 0 and "42501" in blocked.stderr)
    equal("RLS bağlamsız veri göstermedi", "0", db.sql("SELECT count(*) FROM inventory.piece", role=APP_ROLE))


def restore_pilot(output):
    meta = json.loads((output / "pilot.json").read_text())
    refs = json.loads((output / "references.json").read_text())
    before = json.loads((output / "source-rows.json").read_text())
    archive = output / meta["archive"]
    equal("Geri yükleme stoku ve kaynakları için girdi özeti", meta["sha256"], digest(archive))
    with cluster("bkp-p15-restore-") as db:
        timing = restore(db, output, archive, "pilot-restore")
        write(output / "restore.json", timing | {"restoredSnapshotAt": meta["snapshotAt"]})
        after = rows(db)
        for table in TABLES:
            equal(f"{table} satır ve alan eşitliği ({len(before[table])})", True, before[table] == after[table])
        write(output / "restored-rows.json", after)
        roles(db)
        restored_api(db, output, refs)


def legacy_binary(directory, output):
    commit = subprocess.check_output(["git", "rev-parse", "5de2476"], cwd=ROOT, text=True).strip()
    archive = Path(directory) / "legacy.tar"
    command = ("git", "archive", "--format=tar", f"--output={archive}", commit)
    print(shlex.join(command))
    subprocess.run(command, cwd=ROOT, check=True)
    checkout = Path(directory).resolve() / "legacy"
    checkout.mkdir()
    subprocess.run(("tar", "-xf", str(archive), "-C", str(checkout)), cwd=ROOT, check=True)
    project = "src/api/Bilsoft.Kuyumculuk.Api.csproj"
    commands = (("dotnet", "restore", project, "--locked-mode", "-p:NuGetAudit=false"),
                ("dotnet", "build", project, "-c", "Release", "--no-restore"))
    with (output / "legacy-build.log").open("w", encoding="utf-8") as log:
        for command in commands:
            print(shlex.join(command), flush=True)
            subprocess.run(command, cwd=checkout, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=130)
    # The current harness supplies the sentetik auth handler. The application assembly is from the archived commit.
    host = Path(directory) / "legacy-fixture-host"
    shutil.copytree(TESTS.parent, host)
    api = checkout / "src/api/bin/Release/net10.0/Bilsoft.Kuyumculuk.Api.dll"
    shutil.copyfile(api, host / api.name)
    print(f"Eski uygulama DLL SHA-256 {digest(api)}", flush=True)
    return commit, host / TESTS.name


def migration_rollback(output):
    with tempfile.TemporaryDirectory(prefix="bkp-p15-code-", dir="/tmp") as directory:
        commit, old = legacy_binary(directory, output)
        with cluster("bkp-p15-upgrade-") as source:
            source.migrate(stock_operations=False)
            stock_fixtures(source)
            seed_legacy_stock(source)
            with source.api(fixture=True, test_binary=old) as (api, _):
                start_cash(api)
                equal("017 ve eski API: satılabilir parça", True, inventory(api, "/pieces/BK-D000001")["available"])
            base = rows(source, ("inventory.piece", "inventory.stock_movement", "cash.register_day", "pricing.branch_membership"))
            meta = backup(source, output, "before-018")
            private(source, output, (*source.psql(MIGRATION_ROLE), "-f", STOCK_MIGRATION), "apply-018")
            with source.api(fixture=True) as (api, _):
                equal("018 migration'dan sonra özgün barkod açık", True, inventory(api, "/pieces/BK-D000001")["available"])
                from uuid import uuid4
                count = stock_ops(api, "/counts", 201, data={"requestId": str(uuid4())})
                count_id = count["header"]["id"]
                stock_ops(api, f"/counts/{count_id}/finish", 201, data={})
                applied = stock_ops(api, f"/counts/{count_id}/apply", 201, data={"reason": "Pilot geri dönüş provası"})
                equal("Yeni uygulama sayım çıkışını tanır", False, inventory(api, "/pieces/BK-D000001")["available"])
            with source.api(fixture=True, test_binary=old) as (api, _):
                equal("Eski uygulama 018 sayım çıkışını yanlış satılabilir gösteriyor", True,
                      inventory(api, "/pieces/BK-D000001")["available"])
            post = backup(source, output, "after-018-quarantine")
            write(output / "post-backup-change.json", {"count": count_id, "appliedAt": applied["header"]["appliedAt"],
                "newMovement": "count_out", "barcode": "BK-D000001", "legacyCompatibility": "incompatible", "legacyCommit": commit})
        with cluster("bkp-p15-rollback-") as destination:
            timing = restore(destination, output, output / meta["archive"], "before-018-restore")
            equal("Yedekle dönüşte 017 tablo verisi", base, rows(destination, tuple(base)))
            equal("Yedekten sonraki 018 iş olayı geri dönmedi", "t", destination.sql("SELECT to_regclass('stock_ops.count_session') IS NULL"))
            with destination.api(fixture=True, test_binary=old) as (api, _):
                http(api, "/health/ready", 200)
                equal("Eski uygulama ve 017 veri birlikte geri döndü", True, inventory(api, "/pieces/BK-D000001")["available"])
            write(output / "rollback.json", timing | {"restoredSnapshotAt": meta["snapshotAt"],
                  "postBackupAppliedAt": applied["header"]["appliedAt"], "legacyCommit": commit})
        with cluster("bkp-p15-forward-") as recovered:
            recovery = restore(recovered, output, output / post["archive"], "after-018-restore")
            with recovered.api(fixture=True) as (api, _):
                count_after = stock_ops(api, f"/counts/{count_id}")
                equal("Yedek sonrası olay 018 karantina kopyasından kurtarıldı", [count_id, applied["header"]["appliedAt"]],
                      [count_after["header"]["id"], count_after["header"]["appliedAt"]])
                equal("Kurtarılan 018 kopyasında parça sayımda eksik", False, inventory(api, "/pieces/BK-D000001")["available"])
            write(output / "quarantine-recovery.json", recovery | {"restoredSnapshotAt": post["snapshotAt"], "recoveredCount": count_id})


def outage(output):
    with tempfile.TemporaryDirectory(prefix="bkp-p15-outage-", dir="/tmp") as directory:
        with panel_fixture(directory, web_server, store_day=True) as (db, provider, api, web):

            def read_ready(expected):
                http(api, "/health/ready", expected)
                print(f"{now()} yerel sağlık gözlemi {expected}", flush=True)

            read_ready(200)
            report = endpoints(api, provider)
            report("/reports/stock")
            public = "/api/v2/public/stores/demo/prices"
            http(web, public, 200)
            started = time.monotonic()
            status = db.control("stop")
            print("pg_ctl stop -m fast · çıkış", status.returncode)
            try:
                http(api, "/health/live", 200)
                read_ready(503)
                report("/reports/stock", 503)
                http(web, public, 503)
            finally:
                status = db.control("start")
                print("pg_ctl start · çıkış", status.returncode)
            read_ready(200)
            report("/reports/stock")
            print(f"Veritabanı kesinti ve toparlanma gözlemi {time.monotonic() - started:.3f} sn.")
            for file in ("pg.log", "api.log"):
                shutil.copyfile(db.directory / file, output / f"outage-{file}")


def service_outage(output):
    with tempfile.TemporaryDirectory(prefix="bkp-p15-service-", dir="/tmp") as directory:
        with panel_fixture(directory, web_server, store_day=True) as (db, _, api, web):
            http(api, "/health/live", 200)
            public = "/api/v2/public/stores/demo/prices"
            http(web, public, 200)
            # Resolve the Kestrel process from its owned TCP port inside this generated fixture.
            port = api.rsplit(":", 1)[1]
            pid = subprocess.check_output(("lsof", "-nP", "-t", f"-iTCP:{port}", "-sTCP:LISTEN"), text=True).strip()
            started = time.monotonic()
            os.kill(int(pid), signal.SIGTERM)
            http(web, public, 503)
            try:
                urlopen(api + "/health/live", timeout=2)
            except URLError:
                print("Kestrel durdu; canlılık bağlantısı kurulamadı.")
            else:
                raise AssertionError("Kestrel hâlâ yanıt veriyor.")
            shutil.copyfile(db.directory / "api.log", output / "service-before-restart.log")
            db.env["PanelFixture__ApiUrl"] = api
            with db.api(panel_fixture=True) as (restarted, _):
                equal("Kestrel aynı test adresinde tekrar açıldı", api, restarted)
                http(api, "/health/live", 200)
                http(api, "/health/ready", 200)
                http(web, public, 200)
            print(f"API kesinti ve toparlanma gözlemi {time.monotonic() - started:.3f} sn.")


CASES = {
    "P15-SOURCE[001-018]": catalog,
    "P15-PREREQUISITES[local]": prerequisite_inventory,
    "P15-TERMINALS[2,TV,VITRIN]": terminal_run,
    "P15-BACKUP[custom]": check_archive,
    "P15-RESTORE[isolated]": restore_pilot,
    "P15-MIGRATION[017,018,rollback]": migration_rollback,
    "P15-OUTAGE[postgres]": outage,
    "P15-OUTAGE[kestrel]": service_outage,
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--case", choices=CASES)
    parser.add_argument("--pilot-data", type=Path, help="Yedek ve geri yükleme için önceki pilot çıktı dizini")
    parser.add_argument("--standard-ports", action="store_true", help="Sahipliği doğrulanan yerel 3000/5080 dinleyicilerini pilot için kullan")
    args = parser.parse_args()
    output = args.output.resolve()
    if args.case:
        output.mkdir(parents=True, exist_ok=True)
        try:
            if args.case == "P15-TERMINALS[2,TV,VITRIN]":
                terminal_run(output, standard_ports=args.standard_ports)
            else:
                CASES[args.case](output)
        except Blocked as error:
            print(f"Bloke · {error}", file=sys.stderr)
            return 77
        return 0
    run = Run(output)
    data = args.pilot_data.resolve() if args.pilot_data else output / "pilot"
    def run_case(case, path=data):
        flags = ("--standard-ports",) if args.standard_ports and case == "P15-TERMINALS[2,TV,VITRIN]" else ()
        return run.execute(case, sys.executable, "-B", "tests/pilot/rehearse.py", "--case", case, "--output", str(path),
                           *flags, blocked=(77,))
    results = [run_case("P15-SOURCE[001-018]", output), run_case("P15-PREREQUISITES[local]", output)]
    terminal = run_case("P15-TERMINALS[2,TV,VITRIN]") if not args.pilot_data else True
    results.append(terminal)
    if terminal:
        results.append(run_case("P15-BACKUP[custom]"))
        results.append(run_case("P15-RESTORE[isolated]"))
    else:
        run.skip(["P15-BACKUP[custom]", "P15-RESTORE[isolated]"], "Başarılı pilot verisi gerekli.")
    results.append(run_case("P15-MIGRATION[017,018,rollback]", output / "migration"))
    results.append(run_case("P15-OUTAGE[postgres]", output / "outages"))
    results.append(run_case("P15-OUTAGE[kestrel]", output / "outages"))
    results.append(run.browser("PANEL-09B-LOGIN[production]"))
    results.extend(run.browser(case) for case in ("WEB-GOLD[refresh]", "WEB-GOLD[retention]"))
    return int(not all(results))


if __name__ == "__main__":
    sys.exit(main())
