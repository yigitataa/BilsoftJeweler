"""Run the TL cash contract against isolated PostgreSQL and the ASP.NET test host."""

import argparse
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from postgres_inventory import seed_legacy_stock, totals as stock_totals, call as inventory_call
from postgres_pricing import APP_ROLE, MIGRATION_ROLE, ROOT, TESTS, Blocked, Cluster, equal, http, wait_for

NEW_MIGRATION = "db/migrations/004_cash_register.sql"


def call(api, path="", status=200, *, branch=1, subject="fixture-a", data=None):
    return http(api, f"/api/v1/admin/branches/{branch}/cash{path}", status,
                method="GET" if data is None else "POST", body=data,
                headers={"X-Test-Subject": subject} if subject else None)


def start(api, amount="2000.00", **kwargs):
    return call(api, "/open", 201, data={"openingAmount": amount}, **kwargs)


def movement(kind="cash_in", amount="500.00", reason="Deneme nakit işlemi", reference=""):
    return {"requestId": str(uuid4()), "kind": kind, "amount": amount, "reason": reason, "reference": reference}


def move(api, day, data, status=201, **kwargs):
    return call(api, f"/{day['id']}/movements", status, data=data, **kwargs)


def close(api, day, count, status=200, **kwargs):
    return call(api, f"/{day['id']}/close", status, data={"countedCash": count}, **kwargs)


def counts(db):
    return db.sql("""
        SELECT (SELECT count(*) FROM cash.register_day),
               (SELECT count(*) FROM cash.register_day WHERE closed_at IS NULL),
               (SELECT count(*) FROM cash.register_day WHERE closed_at IS NOT NULL),
               (SELECT count(*) FROM cash.movement)
        """, role=MIGRATION_ROLE)


def fixtures(db):
    db.seed_branches()
    db.file("tests/integration/branch_memberships.sql", MIGRATION_ROLE)
    db.sql("""
        INSERT INTO pricing.branch_membership (subject, branch_id, can_open_cash, can_write_cash_movement, can_create_sale)
        VALUES ('fixture-cashier', 1, true, true, true);
        UPDATE pricing.branch_membership SET can_open_cash = true, can_write_cash_movement = true,
            can_close_cash = true, can_create_sale = true, can_return_sale = true
        WHERE subject IN ('fixture-a', 'fixture-b');
        """, role=MIGRATION_ROLE)


def verify_layout(db):
    equal("RLS etkin tablolar", "movement,register_day", db.sql("""
        SELECT string_agg(relname, ',' ORDER BY relname)
        FROM pg_class WHERE relnamespace = 'cash'::regnamespace AND relrowsecurity AND relkind = 'r'
        """))
    equal("Boş kasa sayacı", "0|0|0|0", counts(db))


def existing(db):
    for migration in ("001_pricing.sql", "002_branch_authorization.sql", "003_inventory.sql"):
        db.file("db/migrations/" + migration, MIGRATION_ROLE)
    db.seed_branches()
    db.file("tests/integration/branch_memberships.sql", MIGRATION_ROLE)
    db.sql("UPDATE pricing.branch_membership SET can_write_catalog = true, can_receive_stock = true WHERE subject = 'fixture-a'",
           role=MIGRATION_ROLE)
    db.seed_rate()
    before_prices = db.persisted_rows()
    seed_legacy_stock(db)
    before = stock_totals(db)
    db.file(NEW_MIGRATION, MIGRATION_ROLE)
    verify_layout(db)
    equal("Mevcut fiyat verileri aynı", before_prices, db.persisted_rows())
    equal("Ürün, tekil parça ve hareket sayısı aynı", before, stock_totals(db))
    db.file("db/migrations/005_sales.sql", MIGRATION_ROLE)
    with db.api(fixture=True) as (api, _):
        inventory = inventory_call(api)
        equal("Eski kart, barkod, stok ve üyelik erişilebilir",
              ["DEMO-GMS-01", "BK-D000001", True, {"canWriteCatalog": True, "canReceiveStock": True}],
              [inventory["products"][0]["sku"], inventory["pieces"][0]["barcode"],
               inventory["pieces"][0]["available"], inventory["permissions"]])
        equal("Yeni kasa izinleri varsayılan kapalı", {"canOpen": False, "canWriteMovement": False, "canClose": False},
              call(api)["permissions"])


def demo(db, api):
    equal("Açılış öncesi", None, call(api)["day"])
    day = start(api)
    equal("Açılış", ["2000.00", "2000.00", "0.00"], [day["openingAmount"], day["expectedCash"], day["cardTotal"]])
    incoming = move(api, day, movement(reason="Kasa takviyesi", reference="DEMO-IN"))
    expense = move(api, day, movement("expense", "150.00", "Ofis gideri", "DEMO-EXP"))
    card = move(api, day, movement("card_in", "300.00", "POS tahsilatı", "DEMO-POS"))
    for item, kind, ref in ((incoming, "cash_in", "DEMO-IN"), (expense, "expense", "DEMO-EXP"), (card, "card_in", "DEMO-POS")):
        equal("Şube, gün, tür, kullanıcı ve referans",
              [1, day["id"], day["businessDate"], kind, "fixture-a", ref],
              [item[key] for key in ("branchId", "dayId", "businessDate", "kind", "actorSubject", "reference")])
        assert item["occurredAt"]
    visible = call(api)["day"]
    equal("Toplam ve hareket sayısı", ["2350.00", "300.00", 3],
          [visible["expectedCash"], visible["cardTotal"], len(visible["movements"])])
    mismatch = close(api, day, "2340.00", 409)
    equal("Sayım reddi", ["count_mismatch", {"expectedCash": "2350.00", "countedCash": "2340.00", "difference": "-10.00"}],
          [mismatch["status"], mismatch["reconciliation"]])
    equal("Farktan sonra kasa açık", "1|1|0|3", counts(db))
    accepted = close(api, day, "2350.00")
    assert accepted["closedAt"]
    equal("Kapanışta sayım, kart ve hareketler", ["2350.00", "300.00", 3],
          [accepted["countedCash"], accepted["cardTotal"], len(accepted["movements"])])
    equal("Kapalı kasada hareket", "cash_closed", move(api, day, movement(), 409)["status"])
    equal("Kapalı aynı günde açılış", "day_already_exists",
          call(api, "/open", 409, data={"openingAmount": "1.00"})["status"])
    equal("Kalıcı kapanış ve hareketler", "1|0|1|3", counts(db))


def input_rejection(db, api, amount):
    equal("Geçersiz açılış", {"status": "invalid_opening"},
          call(api, "/open", 400, data={"openingAmount": amount}))
    equal("Kasa kaydı yazılmadı", "0|0|0|0", counts(db))


def exact_money(db, api):
    day = start(api, "0")
    move(api, day, movement("cash_in", "0.10"))
    again = movement("cash_in", "0.20")
    saved = move(api, day, again)
    equal("Tekrar aynı hareket", saved, move(api, day, again, 200))
    equal("İstek kimliği farklı tutarda reddedilir", "movement_conflict",
          move(api, day, again | {"amount": "0.21"}, 409)["status"])
    move(api, day, movement("cash_out", "0.10"))
    move(api, day, movement("card_in", "0.01"))
    equal("Gerekçesiz hareket", {"status": "invalid_movement"}, move(api, day, movement(reason=" "), 400))
    equal("Üç ondalıklı hareket", {"status": "invalid_movement"}, move(api, day, movement(amount="0.011"), 400))
    equal("Üç ondalıklı sayım", {"status": "invalid_count"}, close(api, day, "0.201", 400))
    view = call(api)["day"]
    equal("Tam kuruş hesabı ve otomatik referans", ["0.20", "0.01", True],
          [view["expectedCash"], view["cardTotal"], saved["reference"].startswith("manual:")])
    equal("Dört hareket", "1|1|0|4", counts(db))


def parallel_open(db, api):
    def compete(_):
        return call(api, "/open", None, data={"openingAmount": "2000.00"})
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(compete, range(2)))
    equal("İki açılışın HTTP kodları", [201, 409], sorted(code for code, _ in replies))
    equal("Tek açık gün", "1|1|0|0", counts(db))
    direct = db.sql("""
        INSERT INTO cash.register_day (branch_id, id, business_date, opening_amount, opened_by, opened_at)
        SELECT branch_id, gen_random_uuid(), business_date + 1, 0, opened_by, now()
        FROM cash.register_day WHERE branch_id = 1
        """, role=MIGRATION_ROLE, check=False)
    equal("Uygulama kilidinden bağımsız açık gün unique index", True,
          direct.returncode != 0 and "23505" in direct.stderr and "cash_one_open_day" in direct.stderr)


def parallel_close(db, api):
    day = start(api)
    def compete(_):
        return close(api, day, "2000.00", None)
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(compete, range(2)))
    equal("İki kapanışın HTTP kodları", [200, 409], sorted(code for code, _ in replies))
    equal("Tek kapalı kayıt", "1|0|1|0", counts(db))


def authorization(db, api):
    call(api, status=401, subject=None)
    call(api, "/open", 401, subject=None, data={"openingAmount": "10.00"})
    call(api, "/open", 403, subject="fixture-a-viewer", data={"openingAmount": "10.00"})
    call(api, status=404, branch=2)
    day = start(api, subject="fixture-cashier")
    expected = {"canOpen": False, "canWriteMovement": False, "canClose": False}
    equal("Salt okuma izinleri", expected, call(api, subject="fixture-a-viewer")["permissions"])
    move(api, day, movement(), 403, subject="fixture-a-viewer")
    close(api, day, "2000.00", 403, subject="fixture-cashier")
    close(api, day, "2000.00", 403, subject="fixture-a-viewer")
    move(api, day, movement(), 404, branch=2, subject="fixture-b")
    close(api, day, "2000.00", 404, branch=2, subject="fixture-b")
    move(api, day, movement("sale_cash"), 400)
    move(api, day, movement(), subject="fixture-cashier")
    equal("RLS bağlamı olmadan satırlar", "0|0", db.sql("""
        SELECT (SELECT count(*) FROM cash.register_day), (SELECT count(*) FROM cash.movement)
        """, role=APP_ROLE))
    direct = db.sql(f"""
        BEGIN;
        SET LOCAL pricing.auth_subject = 'fixture-a-viewer';
        SET LOCAL pricing.branch_id = '1';
        INSERT INTO cash.movement VALUES (1, '{day['id']}', gen_random_uuid(), 'cash_in',
            1, 'RLS deneme', 'RLS', 'fixture-a-viewer', now());
        ROLLBACK;
        """, role=APP_ROLE, check=False)
    equal("RLS salt okuma doğrudan hareket yazımı", True, direct.returncode != 0 and "42501" in direct.stderr)
    equal("Yalnız izinli hareket", "1|1|0|1", counts(db))


def midnight(db, api, clockfile):
    day = start(api)
    equal("İstanbul 23:59:59 tarihinde açılış", "2026-12-03", day["businessDate"])
    replacement = clockfile.with_suffix(".tmp")
    replacement.write_text("2026-12-03T21:00:00Z")
    replacement.replace(clockfile)
    view = call(api)
    equal("Gece yarısında eski kasa görünür ve açık kalır", ["2026-12-04", "2026-12-03", None],
          [view["businessDate"], view["day"]["businessDate"], view["day"]["closedAt"]])
    blocked = call(api, "/open", 409, data={"openingAmount": "20.00"})
    equal("İkinci günde açılış engeli", ["previous_day_open", "2026-12-03"],
          [blocked["status"], blocked["businessDate"]])
    equal("Eski güne yeni hareket yok", "previous_day_open", move(api, day, movement(), 409)["status"])
    close(api, day, "2000.00")
    equal("Yeni gün açıldı", "2026-12-04", start(api, "20.00")["businessDate"])
    equal("Eski gün kapalı, yeni gün açık", "2|1|1|0", counts(db))


def ordered_race(db, api, movement_first):
    day = start(api)
    payload = movement()
    lock = "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND classid=4294967295 AND objid=4294967295 AND "
    amount = "2500.00" if movement_first else "2000.00"
    write = lambda: move(api, day, payload, None)
    finish = lambda: close(api, day, amount, None)
    commands = [write, finish] if movement_first else [finish, write]
    with subprocess.Popen(db.psql(), cwd=ROOT, env=db.env, text=True, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as holder, ThreadPoolExecutor(max_workers=2) as pool:
        try:
            holder.stdin.write("BEGIN; SELECT pg_advisory_xact_lock(-1);\n")
            holder.stdin.flush()
            wait_for(lambda: db.sql(lock + "granted") == "1", "kasa kilidi tutuldu")
            first = pool.submit(commands[0])
            wait_for(lambda: db.sql(lock + "NOT granted") == "1", "ilk HTTP isteği kilitte")
            second = pool.submit(commands[1])
            wait_for(lambda: db.sql(lock + "NOT granted") == "2", "ikinci HTTP isteği kilitte")
            equal("Aynı kilitteki HTTP istekleri", "2", db.sql(lock + "NOT granted"))
            holder.communicate("COMMIT;\n", timeout=5)
            one, two = first.result(), second.result()
        finally:
            if holder.poll() is None:
                holder.kill()
                holder.wait()

    if movement_first:
        equal("Hareket önce: 201, kapanış 200 ve harekete dahil 2500.00", [201, 200, "2500.00"],
              [one[0], two[0], two[1]["expectedCash"]])
        equal("Kalıcı bir kapanış ve bir hareket", "1|0|1|1", counts(db))
    else:
        equal("Kapanış önce: 200, hareket 409 ve cash_closed", [200, 409, "cash_closed"],
              [one[0], two[0], two[1]["status"]])
        equal("Kalıcı bir kapanış, hareket yok", "1|0|1|0", counts(db))


def commerce(db, api):
    start(api)
    db.sql("""
        CREATE TABLE cash.fixture_sale (label text PRIMARY KEY);
        GRANT INSERT ON cash.fixture_sale TO bilsoft_app;
        """, role=MIGRATION_ROLE)
    result = db.run("dotnet", str(TESTS), "cash-commerce-fixture", check=False)
    print(result.stdout, end="")
    if result.stderr:
        print(result.stderr, file=sys.stderr)
    equal("Ticari işlem fixture çıkışı", 0, result.returncode)
    equal("Çağıranın kayıtları ve kasa hareketleri birlikte kalıcı", "committed-refund,committed-sale", db.sql(
        "SELECT string_agg(label, ',' ORDER BY label) FROM cash.fixture_sale", role=MIGRATION_ROLE))
    state = call(api)["day"]
    equal("Satış ve iadelerin net fiziksel ve kart etkisi", ["3150.00", "275.00", 4],
          [state["expectedCash"], state["cardTotal"], len(state["movements"])])


BAD_INPUT = {"C05-INPUT[-1]": "-1", "C05-INPUT[0.001]": "0.001", "C05-INPUT[1000000000000]": "1000000000000"}
CASES = {
    "C05-MIGRATION[empty]": "001–004 boş PostgreSQL kümesine uygulanır.",
    "C05-MIGRATION[existing]": "04 şeması, üye kayıtları, stok ve fiyat korunarak yükselir.",
    "C05-DEMO": "2000+500−150 nakit, 300 ayrı kart; −10.00 reddi ve doğru sayımla kapanış.",
    "C05-OPEN[parallel]": "İki açılıştan biri kabul edilir; veritabanı ikinci açık günü engeller.",
    "C05-CLOSE[parallel]": "İki eşzamanlı kapanıştan yalnız biri kabul edilir.",
    "C05-AUTH": "Kasiyer açar ve hareket yazar; yönetici kapatır; salt okuma ve farklı şube engellenir.",
    "C05-CENTS": "Tam kuruş, nakit çıkışı, geçersiz hareket/sayım ve yeniden deneme.",
    "C05-DAY[23:59:59→00:00]": "Europe/Istanbul günü dönerken önceki gün açık kalır.",
    "C05-RACE[movement-first]": "Önceki nakit hareketi kapanış toplamına dahil edilir.",
    "C05-RACE[close-first]": "Kapanıştan sonra yarışan hareket HTTP 409 alır.",
    "C05-COMMERCE": "Çağıranın işleminde satış/iade hareketi, yetki, commit ve rollback.",
    **{case: f"{value} açılış tutarı reddedilir." for case, value in BAD_INPUT.items()},
}


def run_case(case):
    with tempfile.TemporaryDirectory(prefix="bkp-cash-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            if case == "C05-MIGRATION[existing]":
                existing(db)
                return
            db.migrate()
            if case == "C05-MIGRATION[empty]":
                verify_layout(db)
                return
            fixtures(db)
            db.env["ConnectionStrings__Pricing"] = db.env["ConnectionStrings__Pricing"].replace(
                "Maximum Pool Size=1", "Maximum Pool Size=4")
            clockfile = db.directory / "cash-clock"
            if case.startswith("C05-DAY"):
                clockfile.write_text("2026-12-03T20:59:59Z")
                db.env["CashFixture__ClockFile"] = str(clockfile)
            with db.api(fixture=True) as (api, _):
                if case in BAD_INPUT:
                    input_rejection(db, api, BAD_INPUT[case])
                elif case.startswith("C05-DAY"):
                    midnight(db, api, clockfile)
                elif case.startswith("C05-RACE"):
                    ordered_race(db, api, case.endswith("[movement-first]"))
                else:
                    {"C05-DEMO": demo, "C05-OPEN[parallel]": parallel_open, "C05-CLOSE[parallel]": parallel_close,
                     "C05-AUTH": authorization, "C05-CENTS": exact_money, "C05-COMMERCE": commerce}[case](db, api)
        finally:
            db.control("stop", check=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    args = parser.parse_args()
    print(f"{args.case} | Beklenen: {CASES[args.case]}", flush=True)
    try:
        run_case(args.case)
    except Blocked as error:
        print(f"{args.case} | Bloke | {error}", file=sys.stderr)
        sys.exit(77)
    print(f"{args.case} | Geçti", flush=True)
