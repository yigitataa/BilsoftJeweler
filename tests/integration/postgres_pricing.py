"""Exercise the CLI, HTTP API and durable rows in an isolated PostgreSQL cluster."""

import argparse
import json
import os
import pwd
import re
import shutil
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen


# Release API ve test hostu yolları proje konumundan çözülür. İşletme UUID'leri sentetik fixture'a aittir.
ROOT = Path(__file__).resolve().parents[2]
API = ROOT / "src/api/bin/Release/net10.0/Bilsoft.Kuyumculuk.Api.dll"
TESTS = ROOT / "tests/bin/Release/net10.0/Bilsoft.Kuyumculuk.PriceTests.dll"
ADMIN_RULE = "/api/v1/admin/branches/{branch}/price-rule"
BUSINESS_A = "a0000000-0000-4000-8000-000000000001"
BUSINESS_B = "b0000000-0000-4000-8000-000000000002"
APP_ROLE = "bilsoft_app"
MIGRATION_ROLE = "bilsoft_migration"


# Küme, araç veya derleme eksiklikleri test assertion hatasından ayrı raporlanır.
class Blocked(Exception):
    pass


# Gözlenen değeri yaz, beklenenle eşitlik yoksa senaryoyu assertion hatasıyla bitir.
def equal(label, expected, observed):
    print(f"{label} = {json.dumps(observed, ensure_ascii=False, sort_keys=True)}", flush=True)
    if observed != expected:
        raise AssertionError(f"{label}: beklenen {expected!r}, gözlenen {observed!r}")


# Hazırlık sinyalini on saniyeye kadar monoton saatle bekler.
def wait_for(probe, description):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        result = probe()
        if result:
            return result
        time.sleep(0.05)
    raise AssertionError(f"Zaman aşımı: {description}")


# Sentetik kaynak zamanı oluşturur. İsteğe bağlı fark saniye cinsindendir.
def utc_now(offset=0):
    return (datetime.now(timezone.utc) + timedelta(seconds=offset)).isoformat(timespec="milliseconds")


# API zaman damgasını Python datetime'a dönüştürür. Altı haneli kesir normalizasyonu eski Python sürümünü destekler.
def parse_api_time(value):
    # System.Text.Json can emit 1–7 fractional digits; Python 3.9 accepts 3 or 6.
    normalized = re.sub(r"\.(\d+)(?=[+-])", lambda match: "." + match[1][:6].ljust(6, "0"),
                        value.replace("Z", "+00:00"))
    return datetime.fromisoformat(normalized)


# Yerel Unix soketi ve geçici veri dizini olan bağımsız bir PostgreSQL test kümesini yönetir.
class Cluster:
    # Dış libpq ayarlarını devre dışı bırakıp yalnız bu denemeye ait bağlantı ortamını oluştur.
    def __init__(self, directory):
        self.directory = Path(directory)
        self.admin = pwd.getpwuid(os.geteuid()).pw_name
        self.env = {key: value for key, value in os.environ.items()
                    if not key.upper().startswith(("PG", "GOLDAPI__", "GOLDAPI:", "JEWELLERYPRICES__", "JEWELLERYPRICES:",
                                                          "IDENTITYPROVISIONING__", "IDENTITYPROVISIONING:"))}
        self.env.update(
            LC_ALL="C",
            ASPNETCORE_ENVIRONMENT="Production",
            DOTNET_ENVIRONMENT="Production",
            Authentication__Authority="",
            Authentication__Audience="",
            ConnectionStrings__Pricing=(
                f"Host={directory};Port=55432;Database=pricing_test;Username={APP_ROLE};"
                "Timeout=2;Command Timeout=20;Maximum Pool Size=1;Application Name=pricing-verification"
            ),
        )

    # Komutu küme ortamıyla çalıştırır, stdout ve stderr'i toplar ve 30 saniye ile sınırlar.
    def run(self, *args, check=True):
        return subprocess.run(args, cwd=ROOT, env=self.env, capture_output=True, text=True, timeout=30, check=check)

    # Geçici küme için UTF-8 veri dizini açar. Yerel test erişimi Unix soketi üzerinden yürür.
    def initialize(self):
        result = self.run("initdb", "-D", str(self.directory / "data"), "--auth-local=trust",
                          "--auth-host=reject", "--no-locale", "-E", "UTF8", check=False)
        if result.returncode:
            raise Blocked(f"initdb çıkış kodu {result.returncode}\n{result.stdout}{result.stderr}")

    # pg_ctl ile kümeyi açar veya kapatır. Başlatma Unix soketi ve test portuyla sınırlıdır.
    def control(self, action, *, check=True):
        args = ("-o", f"-c listen_addresses='' -c unix_socket_directories={self.directory} "
                "-c dynamic_shared_memory_type=mmap -p 55432") if action == "start" else ("-m", "fast")
        return self.run("pg_ctl", "-D", str(self.directory / "data"), "-l", str(self.directory / "pg.log"),
                        "-w", "-t", "10", *args, action, check=check)

    # Küme açılmazsa PostgreSQL başlangıç kaydını ekleyip örneği Bloke olarak işaretler.
    def start(self):
        result = self.control("start", check=False)
        if result.returncode:
            log = self.directory / "pg.log"
            raise Blocked(f"pg_ctl start çıkış kodu {result.returncode}\n{result.stdout}{result.stderr}\n"
                          f"{log.read_text() if log.exists() else ''}")

    # Rol ve veritabanı için çıktı biçimi ve hata ayrıntıları sabit bir psql komutu kurar.
    def psql(self, role=None, database="pricing_test"):
        return ("psql", "-X", "-Aqt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
                "-h", str(self.directory), "-p", "55432", "-U", role or self.admin, "-d", database)

    # Tek SQL ifadesi çalıştırır. check kapalıysa SQLSTATE gibi hata ayrıntıları için süreç sonucunu döndürür.
    def sql(self, query, *, role=None, database="pricing_test", check=True):
        result = self.run(*self.psql(role, database), "-c", query, check=check)
        return result.stdout.strip() if check else result

    # SQL dosyasını seçilen rol ve veritabanıyla yürütür.
    def file(self, path, role=None, database="pricing_test"):
        self.run(*self.psql(role, database), "-f", path)

    # Yönetici olarak iki rolü oluşturur ve sahipliği migration rolüne ait test veritabanını açar.
    def create_database(self):
        print(f"PostgreSQL = {self.sql('SELECT version()', database='postgres')}", flush=True)
        self.file("db/roles.sql", database="postgres")
        self.sql("CREATE DATABASE pricing_test OWNER bilsoft_migration", database="postgres")

    # Fiyat şemasını ve ardından şube yetkilendirme katmanını migration rolüyle uygular.
    def migrate(self, *, sales=True, accounts=True, gold=True, market=True, access=True, single_admin=True,
                cash_reopening=True, purchase_documents=True, commerce_payments=True, trade_documents=True, cash_count_confirmation=True, workshop=True, stock_operations=True):
        self.file("db/migrations/001_pricing.sql", MIGRATION_ROLE)
        self.file("db/migrations/002_branch_authorization.sql", MIGRATION_ROLE)
        self.file("db/migrations/003_inventory.sql", MIGRATION_ROLE)
        self.file("db/migrations/004_cash_register.sql", MIGRATION_ROLE)
        if sales:
            self.file("db/migrations/005_sales.sql", MIGRATION_ROLE)
            if accounts:
                self.file("db/migrations/006_accounts.sql", MIGRATION_ROLE)
                if gold:
                    self.file("db/migrations/007_gold_trade.sql", MIGRATION_ROLE)
                    if market:
                        self.file("db/migrations/008_market_prices.sql", MIGRATION_ROLE)
                        if access:
                            self.file("db/migrations/009_user_access.sql", MIGRATION_ROLE)
                            if single_admin:
                                self.file("db/migrations/010_single_business_admin.sql", MIGRATION_ROLE)
        if cash_reopening:
            self.file("db/migrations/011_cash_reopening.sql", MIGRATION_ROLE)
        if sales and accounts and purchase_documents:
            self.file("db/migrations/012_purchase_documents_and_sale_baskets.sql", MIGRATION_ROLE)
            if commerce_payments and gold and market and access and single_admin and cash_reopening:
                self.file("db/migrations/013_commerce_payments.sql", MIGRATION_ROLE)
                if trade_documents:
                    self.file("db/migrations/014_trade_documents.sql", MIGRATION_ROLE)
        if cash_reopening and cash_count_confirmation:
            self.file("db/migrations/015_cash_count_confirmation.sql", MIGRATION_ROLE)
            self.file("db/migrations/016_stock_movement_reporting.sql", MIGRATION_ROLE)
            if all((sales, accounts, gold, market, access, single_admin, purchase_documents, commerce_payments, trade_documents, workshop)):
                self.file("db/migrations/017_workshop.sql", MIGRATION_ROLE)
                if stock_operations:
                    self.file("db/migrations/018_stock_operations.sql", MIGRATION_ROLE)
                    self.file("db/migrations/020_tv_products.sql", MIGRATION_ROLE)
        if sales and accounts and gold and market:
            self.file("db/migrations/019_truncgil_jewellery_quotes.sql", MIGRATION_ROLE)
        if market:
            self.file("db/migrations/021_price_stream.sql", MIGRATION_ROLE)

    # Sentetik şubeleri ve başlangıç makaslarını yükler.
    def seed_branches(self):
        self.file("db/fixtures/001_synthetic_branches.sql", MIGRATION_ROLE)

    # Testte kullanılan Release API ikilisinin pricing komutunu kurar.
    def operator(self, command, business, branch, first, second):
        return ("dotnet", str(API), "pricing", command, business, str(branch), str(first), str(second))

    # Operatör komutunu çalıştırır. Beklenen iş kuralı reddi de çıkış ve JSON üzerinden doğrulanır.
    def price_command(self, label, *args, status, code=0, rule=None, publication=None):
        return self.check_command(label, self.run(*self.operator(*args), check=False),
                                  status=status, code=code, rule=rule, publication=publication)

    # CLI sonucunun çıkış kodunu, durumunu ve varsa kural/yayın sürümlerini karşılaştırır.
    @staticmethod
    def check_command(label, result, *, status, code=0, rule=None, publication=None):
        if result.stderr:
            print(result.stderr.strip(), flush=True)
        equal(f"{label} çıkış", code, result.returncode)
        equal(label, {"status": status, "ruleVersion": rule, "publicationVersion": publication},
              json.loads(result.stdout))
        return result

    # Sentetik fiyat olayını gerçek rate komutuyla teslim eder ve kaynak zamanını döndürür.
    def seed_rate(self, business=BUSINESS_A, branch=1, amount=5000, observed=None, rule=1, publication=1):
        observed = observed or utc_now(-1)
        self.price_command(f"Şube {branch} kur teslimi", "rate", business, branch, amount, observed,
                           status="published", rule=rule, publication=publication)
        return observed

    # Kalıcılık ve geri alma denetimleri için beş tablonun sıralı satır değerlerini şema sahibiyle okur.
    def persisted_rows(self):
        return json.loads(self.sql("""
            SELECT jsonb_build_object(
                'branches', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM pricing.branch x),
                'rates', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.branch_id, x.observed_at) FROM pricing.rate_snapshot x),
                'rules', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.branch_id, x.version) FROM pricing.price_rule x),
                'publications', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.branch_id) FROM pricing.current_publication x),
                'audits', (SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.branch_id, x.rule_version), '[]'::jsonb)
                           FROM pricing.rule_audit x))
            """, role=MIGRATION_ROLE))

    # Senaryo sonunda beş fiyat tablosunun satır sayılarını tek sorguyla verir.
    def counts(self):
        return self.sql("""
            SELECT (SELECT count(*) FROM pricing.branch), (SELECT count(*) FROM pricing.rate_snapshot),
                   (SELECT count(*) FROM pricing.price_rule), (SELECT count(*) FROM pricing.current_publication),
                   (SELECT count(*) FROM pricing.rule_audit)
            """, role=MIGRATION_ROLE)

    # Seçime göre üretim Kestrel veya sentetik oturumlu test hostu başlatır. Adresi süreç kaydından bulur.
    @contextmanager
    def api(self, fixture=False, gold_fixture=None, panel_fixture=False, *, test_binary=TESTS):
        args = ("dotnet", str(test_binary), "auth-host") if fixture else (
            "dotnet", str(API), "--urls", "http://127.0.0.1:0")
        if gold_fixture:
            args = ("dotnet", str(TESTS), "gold-api-host", gold_fixture, str(self.directory))
        if panel_fixture:
            args = ("dotnet", str(test_binary), "panel-auth-host")
        env = self.env | ({"ASPNETCORE_ENVIRONMENT": "Testing", "DOTNET_ENVIRONMENT": "Testing"} if fixture else {})
        with (self.directory / "api.log").open("w+") as log:
            process = subprocess.Popen(args, cwd=ROOT, env=env, stdout=log, stderr=log)

            def address():
                output = Path(log.name).read_text()
                if process.poll() is not None:
                    raise AssertionError(f"API başlangıç çıkışı {process.returncode}\n{output}")
                return re.search(r"Now listening on: (http://127\.0\.0\.1:\d+)", output)

            try:
                yield wait_for(address, "Kestrel dinleme adresi").group(1), process.pid
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()


# HTTP kodunu ve varsa JSON gövdesini doğrular. Kod beklentisi verilmezse durum ile gövdeyi birlikte döndürür.
def http(base, path, status, payload=None, *, method="GET", body=None, headers=None):
    headers = dict(headers or {})
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    try:
        response = urlopen(Request(base + path, method=method, data=data, headers=headers), timeout=6)
    except HTTPError as error:
        response = error
    with response:
        if status is not None:
            equal(f"{method} {path} HTTP", status, response.status)
        body = response.read()
        item = json.loads(body) if body else None
        if payload is not None:
            equal(path, payload, item)
        return item if status is not None else (response.status, item)


# Bilinen şubenin kamu uç noktasındaki ilk fiyat satırını okur.
def public_price(base, slug="demo"):
    return http(base, f"/api/v1/public/stores/{slug}/prices", 200)["prices"][0]


# Boş kümede migration, sahiplik, sınırlı izinler, tekrarlı fixture ve işlem kapsamını sınar.
def migrate_schema(db):
    equal("Başlangıç kullanıcı tablosu", "0",
          db.sql("SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')",
                 role=MIGRATION_ROLE))
    db.migrate()
    equal("Migration rolünün sahip olduğu tablolar",
          "branch,branch_membership,current_publication,market_manual,market_quote,market_selection,price_rule,rate_snapshot,rule_audit",
          db.sql("SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_tables "
                 "WHERE schemaname = 'pricing' AND tableowner = 'bilsoft_migration'"))
    equal("Uygulama/şema/rol ayrıcalıkları", "bilsoft_app|f|f|f|f",
          db.sql("SELECT current_user, has_schema_privilege('pricing', 'CREATE'), "
                 "rolsuper, rolbypassrls, pg_has_role('bilsoft_migration','MEMBER') "
                 "FROM pg_roles WHERE rolname = current_user", role=APP_ROLE))
    equal("Migration sonrası boş satır adetleri", "0|0|0|0|0", db.counts())
    db.seed_branches()
    db.seed_branches()
    equal("Yapay işletme/şube eşleşmeleri", f"1|{BUSINESS_A}|demo\n2|{BUSINESS_B}|demo-b",
          db.sql("SELECT id, business_id, slug FROM pricing.branch ORDER BY id", role=MIGRATION_ROLE))
    equal("Uygulama rolünün kamu adresi çözümü", "1|demo\n2|demo-b",
          db.sql("SELECT id, slug FROM pricing.branch ORDER BY id", role=APP_ROLE))
    equal("Bağlamsız RLS sonucu", "0", db.sql("SELECT count(*) FROM pricing.price_rule", role=APP_ROLE))
    equal("İşlem bittiğinde RLS kapsamı", "1\n0", db.sql("""
        BEGIN;
        SET LOCAL pricing.branch_id = '1';
        SELECT branch_id FROM pricing.price_rule;
        COMMIT;
        SELECT count(*) FROM pricing.price_rule;
        """, role=APP_ROLE))
    for label, sql in [
        ("DDL", "CREATE TABLE pricing.denied (id int)"),
        ("Özel işletme kimliklerini toplu okuma", "SELECT business_id FROM pricing.branch"),
        ("Kural geçmişini değiştirme", "UPDATE pricing.price_rule SET spread = 0.9"),
        ("Denetim okuma", "SELECT * FROM pricing.rule_audit"),
        ("Şubeler arası RLS yazımı", "SET LOCAL pricing.branch_id = '1'; INSERT INTO pricing.price_rule VALUES (2, 2, 0.5)"),
    ]:
        result = db.sql(sql, role=APP_ROLE, check=False)
        equal(f"{label} psql çıkışı", 1, result.returncode)
        equal(f"{label} SQLSTATE", True, "42501" in result.stderr)
    equal("Yetki denemelerinden sonra satır adetleri", "2|0|2|0|0", db.counts())


# Şemayı ve fixture'ı doğruladıktan sonra Kestrel hazırlık ucunu denetler.
def migrate_empty(db):
    migrate_schema(db)
    with db.api() as (base, _):
        http(base, "/health/ready", 200, {"status": "ready"})


# PostgreSQL ve API yeniden başlatıldığında kalıcı satırları ve iki şubenin yayın değerlerini karşılaştırır.
def restart_persistence(db):
    db.seed_rate()
    db.seed_rate(BUSINESS_B, 2, 6000)
    db.price_command("Kural güncellemesi", "rule", BUSINESS_A, 1, 1, "0.02",
                     status="updated", rule=2, publication=2)
    equal("Kalıcı satır adetleri", "2|2|3|2|1", db.counts())
    before_rows = db.persisted_rows()
    with db.api() as (base, old_pid):
        before_prices = [public_price(base), public_price(base, "demo-b")]
        equal("Şubelerin tutarları", ["5100.00", "6120.00"], [p["amount"] for p in before_prices])
        equal("Şubelerin yayın sürümleri", [2, 1], [p["publicationVersion"] for p in before_prices])
        equal("Havuzda A → B → A okuması", before_prices[0], public_price(base))
        http(base, "/api/v1/public/stores/unknown/prices", 404)
    db.control("stop")
    db.start()
    with db.api() as (base, new_pid):
        equal("API süreç kimliği değişti", True, old_pid != new_pid)
        http(base, "/health/ready", 200, {"status": "ready"})
        after_prices = [public_price(base), public_price(base, "demo-b")]
        for before, after in zip(before_prices, after_prices):
            # Freshness reflects the wall clock throughout the restart.
            equal("Yeniden başlatmadan sonra yayın", {k: v for k, v in before.items() if k != "status"},
                  {k: v for k, v in after.items() if k != "status"})
    equal("Yeniden başlatmadan sonra beş tablonun satırları", before_rows, db.persisted_rows())
    equal("Yeniden başlatmadan sonra satır adetleri", "2|2|3|2|1", db.counts())


# Kural, yayın ve denetim kaydının birlikte yazımını ve sonraki geçersiz komutların etkisini sınar.
def rule_transaction(db):
    observed = db.seed_rate()
    with db.api() as (base, _):
        fresh = public_price(base)
        equal("İlk yayın tutarı ve durumu", ["5050.00", "FRESH"], [fresh["amount"], fresh["status"]])
        equal("Kursuz şube", ["UNAVAILABLE", None], list(public_price(base, "demo-b")[key]
              for key in ("status", "amount")))
        db.price_command("Kural güncellemesi", "rule", BUSINESS_A, 1, 1, "0.02",
                         status="updated", rule=2, publication=2)
        updated = public_price(base)
        equal("Güncel yayın", ["5100.00", 2], [updated["amount"], updated["publicationVersion"]])
        for field in ("observedAt", "receivedAt", "freshUntil"):
            equal(f"Korunan {field}", fresh[field], updated[field])
    equal("Kural geçmişi", "1|0.01\n2|0.02", db.sql("SELECT version, spread FROM pricing.price_rule "
          "WHERE branch_id=1 ORDER BY version"))
    equal("Denetim satırı", "1|1|2|2", db.sql("SELECT branch_id, previous_rule_version, rule_version, "
          "publication_version FROM pricing.rule_audit"))
    rows = db.persisted_rows()
    db.price_command("Eski beklenen sürüm", "rule", BUSINESS_A, 1, 1, "0.03",
                     status="conflict", code=3, rule=2, publication=2)
    db.price_command("Aynı makas", "rule", BUSINESS_A, 1, 2, "0.02",
                     status="unchanged", rule=2, publication=2)
    db.price_command("Hesaplanamayan tutar", "rule", BUSINESS_A, 1, 2, "-1",
                     status="invalid_price", code=4, rule=2, publication=2)
    db.price_command("Yanlış işletme", "rule", BUSINESS_B, 1, 2, "0.03", status="not_found", code=4)
    db.price_command("Eksik kur", "rule", BUSINESS_B, 2, 1, "0.03", status="no_fresh_rate", code=4, rule=1)
    db.price_command("Yinelenen gözlem", "rate", BUSINESS_A, 1, 6000, observed,
                     status="invalid_rate", code=4, rule=2, publication=2)
    db.price_command("Eski gözlem", "rate", BUSINESS_A, 1, 6000, utc_now(-120),
                     status="invalid_rate", code=4, rule=2, publication=2)
    db.price_command("Gelecekteki gözlem", "rate", BUSINESS_A, 1, 6000, utc_now(120),
                     status="invalid_rate", code=4)
    equal("Reddedilen veya etkisiz komutlardan sonra tüm satırlar", rows, db.persisted_rows())
    db.seed_rate(BUSINESS_B, 2, 6000, utc_now(-120))
    with db.api() as (base, _):
        equal("Bayat kurla son geçerli yayın", "STALE", public_price(base, "demo-b")["status"])
    db.price_command("Bayat kurla kural değişikliği", "rule", BUSINESS_B, 2, 1, "0.03",
                     status="no_fresh_rate", code=4, rule=1, publication=1)
    db.seed_rate(BUSINESS_B, 2, 6100, publication=2)
    equal("Son satır adetleri", "2|3|3|2|1", db.counts())


# İki operatör yazımının aynı şube kilidinde beklemesini sağlar. Kilit açılınca tek sonuç kalıcı olmalıdır.
def race(db):
    db.seed_rate()
    lock_query = "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND objid=1 AND "
    with subprocess.Popen(db.psql(), cwd=ROOT, env=db.env, text=True, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as holder:
        holder.stdin.write("BEGIN; SELECT pg_advisory_xact_lock(1);\n")
        holder.stdin.flush()
        wait_for(lambda: db.sql(lock_query + "granted") == "1", "deney kilidi")
        contenders = []
        try:
            for spread in ("0.02", "0.03"):
                contenders.append(subprocess.Popen(
                    db.operator("rule", BUSINESS_A, 1, 1, spread), cwd=ROOT, env=db.env,
                    text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE))
            wait_for(lambda: db.sql(lock_query + "NOT granted") == "2", "iki eşzamanlı kilit bekleyeni")
            equal("Aynı PostgreSQL kilidindeki bekleyenler", "2", db.sql(lock_query + "NOT granted"))
            holder.communicate("COMMIT;\n", timeout=5)
            equal("Deney kilidi çıkışı", 0, holder.returncode)
            results = []
            for spread, contender in zip(("0.02", "0.03"), contenders):
                out, err = contender.communicate(timeout=10)
                results.append((contender.returncode, spread, out, err))
                print(f"Makas {spread}: çıkış {contender.returncode}, {out.strip()} {err.strip()}", flush=True)
        finally:
            if holder.poll() is None:
                holder.kill()
                holder.wait()
            for contender in contenders:
                if contender.poll() is None:
                    contender.kill()
                contender.wait()
    results.sort()
    equal("Yarış çıkış kodları", [0, 3], [result[0] for result in results])
    for result, status in zip(results, ("updated", "conflict")):
        equal(f"Yarış {status}", {"status": status, "ruleVersion": 2, "publicationVersion": 2},
              json.loads(result[2]))
    winning_spread = results[0][1]
    amount = {"0.02": "5100", "0.03": "5150"}[winning_spread]
    equal("Kazanan kural ve yayın", f"2|{winning_spread}|2|{amount}",
          db.sql("SELECT r.version, r.spread, p.version, trim_scale(p.amount) FROM pricing.current_publication p "
                 "JOIN pricing.price_rule r ON (r.branch_id,r.version)=(p.branch_id,p.rule_version) WHERE p.branch_id=1"))
    equal("Yarış sonrası satır adetleri", "2|1|3|1|1", db.counts())


# Denetim yazımından hemen önce kontrollü DB hatası üretip kural ve yayın geri alımını sınar.
def rollback(db):
    db.seed_rate()
    db.price_command("Önceki başarılı kural", "rule", BUSINESS_A, 1, 1, "0.02",
                     status="updated", rule=2, publication=2)
    before_rows = db.persisted_rows()
    db.sql("""
        CREATE FUNCTION pricing.fail_before_audit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NOT EXISTS (SELECT FROM pricing.price_rule WHERE branch_id = NEW.branch_id
                           AND version = 3 AND spread = 0.03)
               OR NOT EXISTS (SELECT FROM pricing.current_publication WHERE branch_id = NEW.branch_id
                              AND version = 3 AND rule_version = 3 AND amount = 5150)
            THEN
                RAISE EXCEPTION 'Rule and publication must already be written' USING ERRCODE = 'P0001';
            END IF;
            RAISE EXCEPTION 'Controlled failure before audit row' USING ERRCODE = '23514';
        END;
        $$;
        CREATE TRIGGER fail_before_audit BEFORE INSERT ON pricing.rule_audit
        FOR EACH ROW EXECUTE FUNCTION pricing.fail_before_audit();
        """, role=MIGRATION_ROLE)
    result = db.price_command("Kontrollü hata", "rule", BUSINESS_A, 1, 2, "0.03",
                              status="database_error", code=1)
    equal("Kural ve yayın yazıldıktan sonra denetim tetikleyicisi SQLSTATE", "PostgreSQL SQLSTATE 23514",
          result.stderr.strip())
    equal("Hata sonrası beş tablonun kalıcı satırları", before_rows, db.persisted_rows())
    equal("Hata sonrası satır adetleri", "2|1|3|1|1", db.counts())
    with db.api() as (base, _):
        price = public_price(base)
        equal("Hata sonrası HTTP yayını", ["5100.00", 2], [price["amount"], price["publicationVersion"]])
    db.sql("DROP TRIGGER fail_before_audit ON pricing.rule_audit; DROP FUNCTION pricing.fail_before_audit()",
           role=MIGRATION_ROLE)
    db.price_command("Hata kaldırıldıktan sonra aynı sürümle tekrar", "rule", BUSINESS_A, 1, 2, "0.03",
                     status="updated", rule=3, publication=3)
    equal("Tekrar sonrası satır adetleri", "2|1|4|1|2", db.counts())
    equal("Tekrar sonrası denetim geçmişi", "1|2|2\n2|3|3",
          db.sql("SELECT previous_rule_version, rule_version, publication_version FROM pricing.rule_audit "
                 "ORDER BY rule_version"))


# Şema, izin ve DB durumu değişirken canlılık ile hazırlık uçlarının davranışını ölçer.
def readiness(db):
    with db.api() as (base, pid):
        live = "/health/live"
        ready = "/health/ready"
        http(base, live, 200, {"status": "ok"})
        http(base, ready, 503, {"status": "not_ready"})
        db.migrate()
        http(base, ready, 200, {"status": "ready"})
        db.sql("REVOKE INSERT ON pricing.rule_audit FROM bilsoft_app", role=MIGRATION_ROLE)
        http(base, ready, 503, {"status": "not_ready"})
        db.sql("GRANT INSERT ON pricing.rule_audit TO bilsoft_app", role=MIGRATION_ROLE)
        http(base, ready, 200, {"status": "ready"})
        db.control("stop")
        http(base, live, 200, {"status": "ok"})
        http(base, ready, 503, {"status": "not_ready"})
        http(base, "/api/v1/public/stores/demo/prices", 503, {"status": "not_ready"})
        db.start()
        http(base, live, 200, {"status": "ok"})
        http(base, ready, 200, {"status": "ready"})
        print(f"Test boyunca aynı API süreci: {pid}", flush=True)


# Sentetik kullanıcı başlığıyla yönetim GET veya PUT isteği kurar.
def rule_http(base, branch, status, *, subject=None, changes=None, headers=None):
    headers = dict(headers or {})
    if subject:
        headers["X-Test-Subject"] = subject
    return http(base, ADMIN_RULE.format(branch=branch), status, method="PUT" if changes is not None else "GET",
                body=changes, headers=headers)


# Reddedilen işlemlerden önce ve sonra satır adetleri ile değerlerin eşitliğini denetler.
def unchanged_rows(db, before, label):
    after = db.persisted_rows()
    equal(f"{label} kural/yayın/denetim adetleri",
          [len(before[key] or []) for key in ("rules", "publications", "audits")],
          [len(after[key] or []) for key in ("rules", "publications", "audits")])
    equal(f"{label} kalıcı satır değerleri aynı", True, after == before)


# Oturumsuz yönetim isteklerini ve üretim hostunun sentetik test kimliğini reddetmesini doğrular.
def anonymous_rules(db):
    db.seed_rate()
    before = db.persisted_rows()
    with db.api(fixture=True) as (base, _):
        rule_http(base, 1, 401)
        rule_http(base, 1, 401, changes={"expectedVersion": 1, "spread": 0.03})
    unchanged_rows(db, before, "Oturumsuz istekler sonrası")
    with db.api() as (base, _):
        rule_http(base, 1, 401, subject="fixture-a")
        rule_http(base, 1, 401, subject="fixture-a", changes={"expectedVersion": 1, "spread": 0.03},
                  headers={"Authorization": "Bearer invalid-test-token"})
    unchanged_rows(db, before, "Üretim hostunda test başlığı ve geçersiz token sonrası")


# Doğru şube üyeliğini, şubeler arası erişim reddini ve salt okuma yetkisini sınar.
def branch_permissions(db):
    db.seed_rate()
    db.seed_rate(BUSINESS_B, 2, 6000)
    before = db.persisted_rows()
    with db.api(fixture=True) as (base, _):
        equal("A kendi kuralı", {"ruleVersion": 1, "spread": 0.01}, rule_http(base, 1, 200, subject="fixture-a"))
        equal("B kendi kuralı", {"ruleVersion": 1, "spread": 0.02}, rule_http(base, 2, 200, subject="fixture-b"))
        spoof = {"X-Business-Id": BUSINESS_B, "X-Branch-Id": "2"}
        equal("A için B özel okumasının gövdesi", None, rule_http(base, 2, 404, subject="fixture-a", headers=spoof))
        equal("A için B yazımının gövdesi", None, rule_http(base, 2, 404, subject="fixture-a", headers=spoof,
              changes={"expectedVersion": 1, "spread": 0.03, "businessId": BUSINESS_B, "branchId": 2}))
        unchanged_rows(db, before, "İşletmeler arası erişim denemesi sonrası")
        equal("A salt okuma üyeliği", {"ruleVersion": 1, "spread": 0.01},
              rule_http(base, 1, 200, subject="fixture-a-viewer"))
        rule_http(base, 1, 404, subject="fixture-a-viewer", changes={"expectedVersion": 1, "spread": 0.03})
        unchanged_rows(db, before, "Yönetim yetkisi olmayan üye sonrası")


# Npgsql havuz bağlamını gerçek uygulama rolünde denetler ve kapsam dışı DB işlemlerinin reddini doğrular.
def pooled_isolation(db):
    db.seed_rate()
    db.seed_rate(BUSINESS_B, 2, 6000)
    before = db.persisted_rows()
    result = db.run("dotnet", str(TESTS), "auth-rls", check=False)
    print(result.stdout + result.stderr, end="", flush=True)
    equal("Npgsql havuz sınaması çıkışı", 0, result.returncode)
    for label, query in [
        ("Bağlamsız kural yazımı", "INSERT INTO pricing.price_rule VALUES (1, 2, 0.03)"),
        ("A kimliğiyle doğrudan B kural yazımı", "SET LOCAL pricing.auth_subject = 'fixture-a'; "
         "SET LOCAL pricing.branch_id = '2'; INSERT INTO pricing.price_rule VALUES (2, 2, 0.03)"),
        ("Bağlamsız denetim okuması", "SELECT * FROM pricing.rule_audit"),
    ]:
        result = db.sql(query, role=APP_ROLE, check=False)
        equal(f"{label} çıkış", 1, result.returncode)
        equal(f"{label} SQLSTATE 42501", True, "42501" in result.stderr)
        unchanged_rows(db, before, label)


# İki şubenin kamu JSON alanlarını, fiyatını, sürümünü ve UTC zaman sırasını karşılaştırır.
def public_contract(db):
    observed = {"demo": db.seed_rate(), "demo-b": db.seed_rate(BUSINESS_B, 2, 6000)}
    price_fields = ["amount", "direction", "freshUntil", "observedAt", "publicationVersion", "receivedAt",
                    "status", "symbol", "unit"]
    with db.api() as (base, _):
        for slug, amount in (("demo", "5050.00"), ("demo-b", "6120.00")):
            body = http(base, f"/api/v1/public/stores/{slug}/prices", 200)
            equal(f"{slug} yanıt alanları", ["prices", "serverTime"], sorted(body))
            equal(f"{slug} fiyat sayısı", 1, len(body["prices"]))
            price = body["prices"][0]
            equal(f"{slug} fiyat alanları", price_fields, sorted(price))
            equal(f"{slug} yayımlanan tutar", amount, price["amount"])
            equal(f"{slug} sembol, birim, yön, durum ve sürüm",
                  ["XAU_FINE_GRAM", "TRY_PER_FINE_GRAM", "SELL", "FRESH", 1],
                  [price[key] for key in ("symbol", "unit", "direction", "status", "publicationVersion")])
            source = parse_api_time(price["observedAt"])
            received = parse_api_time(price["receivedAt"])
            fresh_until = parse_api_time(price["freshUntil"])
            server = parse_api_time(body["serverTime"])
            equal(f"{slug} kaynak zamanı (UTC)", observed[slug], source.isoformat(timespec="milliseconds"))
            equal(f"{slug} kaynak zamanı sınırı (sn)", 90, (fresh_until - source).total_seconds())
            equal(f"{slug} kaynak, teslim ve sunucu sırası", True, source <= received <= server < fresh_until)


# Bilinmeyen slug ile henüz kur almamış bilinen şubenin HTTP davranışını sınar.
def unknown_or_empty(db):
    db.seed_rate()
    with db.api() as (base, _):
        http(base, "/api/v1/public/stores/bilinmeyen/prices", 404)
        price = public_price(base, "demo-b")
        equal("Snapshot bulunmayan şube durumu", "UNAVAILABLE", price["status"])
        equal("Snapshot bulunmayan şube alanları", [None] * 5,
              [price[key] for key in ("amount", "publicationVersion", "observedAt", "receivedAt", "freshUntil")])


# Yanlış işletme/şube eşleşmesi, yinelenen gözlem ve yabancı anahtar kısıtını sınar.
def reject_invalid_branch_and_duplicate(db):
    observed = db.seed_rate()
    db.seed_rate(BUSINESS_B, 2, 6000)
    before = db.persisted_rows()
    db.price_command("Yanlış işletme ve şube eşleşmesi", "rate", BUSINESS_B, 1, 6000, utc_now(),
                     status="not_found", code=4)
    db.price_command("Yinelenen gözlem", "rate", BUSINESS_A, 1, 6000, observed,
                     status="invalid_rate", code=4, rule=1, publication=1)
    result = db.sql("INSERT INTO pricing.rate_snapshot VALUES (999, now(), now(), 5000)",
                    role=MIGRATION_ROLE, check=False)
    equal("Olmayan şubeye snapshot psql çıkışı", 1, result.returncode)
    equal("Olmayan şubeye snapshot SQLSTATE 23503", True, "23503" in result.stderr)
    unchanged_rows(db, before, "Geçersiz şube ve tekrar teslim sonrası")


# Aynı beklenen sürümle iki PUT yarışır. Başarılı isteğin sonucu ve diğer şubenin verisi doğrulanır.
def race_rule_http(db):
    db.seed_rate()
    db.seed_rate(BUSINESS_B, 2, 6000)
    before = db.persisted_rows()
    db.env["ConnectionStrings__Pricing"] = db.env["ConnectionStrings__Pricing"].replace("Pool Size=1", "Pool Size=2")
    lock_query = "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND objid=1 AND "
    with db.api(fixture=True) as (base, _), ThreadPoolExecutor(max_workers=2) as requests:
        with subprocess.Popen(db.psql(), cwd=ROOT, env=db.env, text=True, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as holder:
            try:
                holder.stdin.write("BEGIN; SELECT pg_advisory_xact_lock(1);\n")
                holder.stdin.flush()
                wait_for(lambda: db.sql(lock_query + "granted") == "1", "yönetim API yarış kilidi")
                contenders = [requests.submit(rule_http, base, 1, None, subject="fixture-a",
                                               changes={"expectedVersion": 1, "spread": spread})
                              for spread in (0.02, 0.03)]
                wait_for(lambda: db.sql(lock_query + "NOT granted") == "2", "iki yönetim API kilit bekleyeni")
                equal("Aynı PostgreSQL kilidindeki HTTP yazımları", "2", db.sql(lock_query + "NOT granted"))
                holder.communicate("COMMIT;\n", timeout=5)
                equal("Yarış kilidi çıkışı", 0, holder.returncode)
            finally:
                if holder.poll() is None:
                    holder.kill()
        results = [contender.result() for contender in contenders]
        equal("Eşzamanlı HTTP yazım sonuçları", [200, 409], sorted(status for status, _ in results))
        winner = next(index for index, (status, _) in enumerate(results) if status == 200)
        for status, body in results:
            expected = {"status": "updated" if status == 200 else "conflict", "ruleVersion": 2,
                        "publicationVersion": 2}
            equal(f"Yarış HTTP {status}", expected, body)
        amount = (5100, 5150)[winner]
        price = public_price(base)
        equal("Kazanan kamu yayını", [f"{amount:.2f}", 2], [price["amount"], price["publicationVersion"]])
    after = db.persisted_rows()
    equal("Yalnızca kazanan kural kalıcı", [{"branch_id": 1, "version": 2, "spread": (0.02, 0.03)[winner]}],
          [row for row in after["rules"] if row not in before["rules"]])
    equal("Kazanan kalıcı yayın", [2, 2, amount],
          [after["publications"][0][key] for key in ("version", "rule_version", "amount")])
    equal("İkinci şubenin yayını", before["publications"][1], after["publications"][1])
    equal("Yarış sonrası satır adetleri", "2|2|3|2|1", db.counts())


# Yetkili PUT'un kuralı, yayını ve denetimi güncellediğini, fiyat zamanını koruduğunu doğrular.
def update_rule_http(db):
    db.seed_rate()
    db.seed_rate(BUSINESS_B, 2, 6000)
    before = db.persisted_rows()
    with db.api(fixture=True) as (base, _):
        original = public_price(base)
        equal("İlk kamu yayını", ["5050.00", 1], [original["amount"], original["publicationVersion"]])
        equal("Yetkili PUT sonucu", {"status": "updated", "ruleVersion": 2, "publicationVersion": 2},
              rule_http(base, 1, 200, subject="fixture-a", changes={"expectedVersion": 1, "spread": 0.02}))
        equal("Özel GET sonucu", {"ruleVersion": 2, "spread": 0.02}, rule_http(base, 1, 200, subject="fixture-a"))
        published = public_price(base)
        equal("Yeni kamu yayını", ["5100.00", 2], [published["amount"], published["publicationVersion"]])
        for field in ("observedAt", "receivedAt", "freshUntil"):
            equal(f"Korunan {field}", original[field], published[field])
    after = db.persisted_rows()
    equal("Kalıcı kural", [{"branch_id": 1, "version": 2, "spread": 0.02}],
          [row for row in after["rules"] if row not in before["rules"]])
    equal("Kalıcı A yayını", [2, 2, 5100], [after["publications"][0][key] for key in ("version", "rule_version", "amount")])
    equal("B yayını aynı", before["publications"][1], after["publications"][1])
    equal("Denetim kaydı", "1|1|2|2", db.sql("SELECT branch_id, previous_rule_version, rule_version, "
          "publication_version FROM pricing.rule_audit", role=MIGRATION_ROLE))
    equal("Son satır adetleri", "2|2|3|2|1", db.counts())


# Taze kur olmayan PUT için 422 bekler ve kalıcı satırların eşitliğini denetler.
def reject_no_rate_http(db):
    before = db.persisted_rows()
    with db.api(fixture=True) as (base, _):
        equal("Taze kur yok", {"status": "no_fresh_rate", "ruleVersion": 1, "publicationVersion": None},
              rule_http(base, 1, 422, subject="fixture-a", changes={"expectedVersion": 1, "spread": 0.02}))
        equal("Kamu fiyat durumu", "UNAVAILABLE", public_price(base)["status"])
    unchanged_rows(db, before, "Kur yokken reddedilen yazım sonrası")


# Makas alanı olmayan istek için 400 bekler ve kalıcı satırları karşılaştırır.
def reject_partial_http(db):
    db.seed_rate()
    before = db.persisted_rows()
    with db.api(fixture=True) as (base, _):
        equal("Eksik makas", {"status": "invalid_request"},
              rule_http(base, 1, 400, subject="fixture-a", changes={"expectedVersion": 1}))
    unchanged_rows(db, before, "Eksik gövdeyle reddedilen yazım sonrası")


# Eski beklenen sürüm gönderildiğinde 409 ve önceki başarılı yayının korunmasını denetler.
def stale_rule_http(db):
    db.seed_rate()
    with db.api(fixture=True) as (base, _):
        rule_http(base, 1, 200, subject="fixture-a", changes={"expectedVersion": 1, "spread": 0.02})
        before = db.persisted_rows()
        equal("Eski expectedVersion sonucu", {"status": "conflict", "ruleVersion": 2, "publicationVersion": 2},
              rule_http(base, 1, 409, subject="fixture-a", changes={"expectedVersion": 1, "spread": 0.03}))
        unchanged_rows(db, before, "409 sonrası")
        price = public_price(base)
        equal("409 sonrası kamu yayını", ["5100.00", 2], [price["amount"], price["publicationVersion"]])


# CLI test kimliğini açıklamasına ve yürütülecek fonksiyona bağlayan katalog.
CASES = {
    "migration": ("Boş DB, migration ve iki sentetik şube", migrate_schema),
    "DB-01": ("Boş DB migration, iki yapay şube ve rol/RLS ayrımı", migrate_empty),
    "DB-02": ("PostgreSQL ve API yeniden başlayınca yayın ve tüm kalıcı satırlar korunur", restart_persistence),
    "DB-03": ("Kural, yayın ve denetim birlikte kaydedilir, geçersiz değişiklikler yazılmaz", rule_transaction),
    "DB-04": ("Aynı beklenen sürümle iki eşzamanlı yazımdan biri kazanır", race),
    "DB-05": ("Denetim öncesi hata kural ve yayını geri alır, denetim adedi korunur", rollback),
    "DB-05[constraints]": ("Geçersiz şube/FK ve yinelenen gözlem kalıcı yayını değiştirmez",
                           reject_invalid_branch_and_duplicate),
    "S-02": ("Migration, yetki ve DB kesintisi hazırlığı etkiler, canlılığı etkilemez", readiness),
    "AUTH-01": ("Oturumsuz GET ve PUT 401; üretim hostunda test kimliği geçersiz; satırlar aynı", anonymous_rules),
    "AUTH-02": ("A, B'nin özel kuralını okuyamaz veya değiştiremez; salt okuma üyesi yazamaz", branch_permissions),
    "AUTH-03": ("Gerçek uygulama rolünde RLS ve tekrar kullanılan fiziksel bağlantının bağlam temizliği", pooled_isolation),
    "AUTH-04": ("İki şubenin kamu fiyat JSON'u sözleşmedeki alanlarla sınırlıdır", public_contract),
    "API-02[postgres]": ("Bilinmeyen şube 404; snapshot olmayan bilinen şube 200/UNAVAILABLE", unknown_or_empty),
    "API-03": ("Yetkili PUT kuralı ve yayını sürümler, bir denetim kaydı yazar", update_rule_http),
    "API-03[no-fresh-rate]": ("Taze kur yokken PUT 422 ve kalıcı satırlar aynı", reject_no_rate_http),
    "API-03[missing-spread]": ("Makas eksikse PUT 400 ve kalıcı satırlar aynı", reject_partial_http),
    "API-04": ("Yetkili yazımda eski expectedVersion 409 ve kalıcı satırlar aynı", stale_rule_http),
    "API-04[concurrent]": ("İki eşzamanlı yetkili PUT 200/409; tek kalıcı değişiklik", race_rule_http),
}


# Önkoşulları kontrol eder, her test için yeni bir küme açar ve başarı, hata veya Bloke çıkışı üretir.
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("id", choices=CASES)
    args = parser.parse_args()
    expected, case = CASES[args.id]
    print(f"{args.id} | Beklenen: {expected}", flush=True)
    try:
        missing = [binary for binary in ("initdb", "pg_ctl", "psql", "dotnet") if shutil.which(binary) is None]
        if missing or (args.id != "migration" and not API.is_file()):
            raise Blocked(f"Eksik araç veya Release derlemesi: {missing or API}")
        auth_case = args.id.startswith(("AUTH-", "API-03", "API-04"))
        if auth_case and not TESTS.is_file():
            raise Blocked(f"Eksik test hostu Release derlemesi: {TESTS}")
        with tempfile.TemporaryDirectory(prefix="bkp-", dir="/tmp") as directory:
            db = Cluster(directory)
            db.initialize()
            try:
                db.start()
                db.create_database()
                if args.id not in ("migration", "DB-01", "S-02"):
                    db.migrate()
                    db.seed_branches()
                if auth_case:
                    db.file("tests/integration/branch_memberships.sql", MIGRATION_ROLE)
                case(db)
            finally:
                db.control("stop", check=False)
    except Blocked as error:
        print(f"{args.id} | Bloke: {error}", flush=True)
        return 77
    except subprocess.CalledProcessError as error:
        print(f"{args.id} | Kaldı: {error}\n{error.stdout}{error.stderr}", flush=True)
        return 1
    except (AssertionError, OSError, ValueError, subprocess.TimeoutExpired) as error:
        print(f"{args.id} | Kaldı: {error}", flush=True)
        return 1
    print(f"{args.id} | Geçti", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
