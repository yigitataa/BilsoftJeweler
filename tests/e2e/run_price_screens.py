"""Run an isolated production API, PostgreSQL and Next.js build for a Playwright case."""

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

# PostgreSQL ve Kestrel kurulumunu entegrasyon koşucusundan kullan.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integration"))
from panel_fixture import panel_fixture, refresh_commerce_rates
from postgres_pricing import (
    API, ROOT, TESTS, BUSINESS_A, BUSINESS_B, Blocked, Cluster, equal, http, public_price, utc_now, wait_for,
)


WEB_BUILD = Path(os.environ.get("PRICE_BENCH_WEB", ROOT / "src/web")).resolve()

# Katalog kimlikleri ve beklenen tarayıcı davranışları.
CASES = {
    "WEB-01": "TV ve vitrin aynı 5050.00 / v1 yayınını okur; REST aralığı yaklaşık 5 sn",
    "WEB-02": "Aynı snapshot, 5100.00 / v2; her ekran en geç 10 sn",
    "WEB-03": "Ağ kesikken 90 sn eşiğinde son veriyle CHECKING",
    "WEB-04[older-http]": "Gecikmiş yayın sürümü 1, ekrandaki sürüm 2’yi geri almaz.",
    "WEB-04[reconnect]": "Ağ kesilince son veri korunur, dönüşte yeni yayın okunur",
    "WEB-05": "Snapshot yokken iki ekran 200 / UNAVAILABLE ve boş alanlar",
    "WEB-05[16x9]": "1920×1080 TV ekranında tutar/durum görünür, ekran görüntüsü alınır",
    "WEB-05[9x16]": "900×1600 vitrin ekranında tutar/durum görünür, ekran görüntüsü alınır",
    "WEB-FLOW": "Eski yanıt WAITING, güncel yanıtın PostgreSQL yazımı gecikince STALE, iyileşince FRESH",
    "WEB-GOLD[refresh]": "GoldAPI gram kuru iki ekranda yeni sürüme ilerler ve istek sınırında durur",
    "WEB-GOLD[retention]": "Geçersiz yanıtlar son yayını korur, çekim sınırına ulaşılır ve ekranlar CHECKING olur",
    "S-03[playwright-failure]": "Kontrollü Playwright assertion hatası oluşur",
}

PANEL_CASES = {
    "PANEL-GOLD-PURCHASE": "Nakit hurda alımı, ayrı has gram ve kaynaklı hurda çıkışı.",
    "PANEL-GOLD-TRADE": "Takas önizlemesi, cari fark, tahsilat sonrası fiziki teyitli iade.",
    "PANEL-ACCOUNTS": "Cari kart, has gram, vadeli alım, ödeme, kısmi satış, tahsilat ve tam iade.",
    "PANEL-SALE": "Klavye barkodu, sabit fiyat, nakit satış, aynı anahtarla tekrar, tam iade ve kapalı kasada ret",
    "PANEL-TV": "Stok, fotoğraf yayını, şube yalıtımı ve altın geçişleri",
    "PANEL-STOCK": "Kalıcı kart, ağırlıkları ayrı tekil stok, Code 128 etiket ve barkod arama",
    "PANEL-CASH": "Kalıcı açılış, nakit hareketleri, ayrı POS, sayım farkı ve kapanış",
    "PANEL-ROLES": "İzole Chrome: tek İşletme Yöneticisi, mevcut modüllerde işlem ve son yönetici koruması.",
    "PANEL-09B-DAY": "Tek yöneticiyle normal tarayıcıda kasa, vadeli alım, barkodla satış, tam iade ve kapanış. Yenileme, şube ve kayıt bağlantıları.",
    "PANEL-09C-DAY": "Dört parçalı alış, yinelenen barkod ve iki satırlı satış ile tam iade.",
    "PANEL-MARKET": "Aynı TV ve vitrin satırları, şube seçimi, manuel giriş ve çevrimdışı süre sonu.",
    "PANEL-PRICES": "Özel şube API'siyle boş, taze ve eski yayın; ilk HTTP hatasında UNAVAILABLE",
}
CASES.update({
    f"{case}[{viewport}]": expected
    for case, expected in PANEL_CASES.items()
    for viewport in ("1366x768", "1920x1080")
})
PANEL_ACCESS_CASES = {
    "P03-SESSION": "Oturumsuz özel erişim, geçersiz geri dönüş ve yanlış JWT hedef kitlesi reddedilir. İki sekmede çıkış.",
    "P03-BRANCHES": "İki işletmenin üyelik listeleri ayrıdır. Şube değişiminde eski veri silinir, yabancı şube reddedilir.",
    "P03-READ": "Salt okuma üyesi %1/v1 görür ve yazamaz.",
    "P03-PUBLISH": "A makası %2,5/v2 olur. Panel, kamu API, TV ve vitrin 5125.00 gösterir. B ve ek şube korunur.",
    "P03-CONFLICT": "Eski sürüm 409. Taslak korunur ve güncel kural yüklendikten sonra yeniden onay gerekir.",
    "P03-RATE[missing]": "Kursuz yazım 422. Taze kur uyarısı, yerel taslak ve son kural görünür.",
    "P03-RATE[stale]": "Eski yayın CHECKING kalır. Taze kur uyarısı ile makas yazımı 422 döner.",
    "P03-RATE[connection]": "Bağlantı hatası ayrı gösterilir, makas ve taslak korunur.",
    "P03-EXPIRY": "8 saniyelik sentetik oturum sona erer. API 401 ve aynı panele yeniden giriş.",
    "P03-PRODUCTION": "Üretim API ve panel sentetik belirteçle oturum açmaz.",
}
CASES.update(PANEL_ACCESS_CASES)
CASES["I04-UI[states]"] = "Stok açılışında yükleniyor, boş, hata ve yetkisiz durumları."
CASES["C05-UI[overnight]"] = "Önceki açık iş günü gösterilir ve kapatılmadan yeni gün açılmaz."
CASES["PANEL-09B-SUMMARY[states]"] = "Geciken özet yükleniyor, 503 ayrı hata, tekrar gerçek boş gün gösterir."
CASES["PANEL-09B-CASH[reopen]"] = "Tek yönetici aynı gün kasayı yeniden açar, satış yapar ve önceki sayımı koruyarak yeni sayımla kapatır."
CASES.update({
    "PANEL-10[USD]": "USD alım ve satımı, 60 USD ve 3000 TL bakiye.",
    "PANEL-10[EUR]": "EUR alım ve satımı, 30 EUR ve 3910 TL bakiye.",
    "PANEL-10[mixed]": "İki parçalı karma satış, iki kayıtlı ödeme ve özgün tutarlı tam iade.",
    "PANEL-10[POS]": "Kart, taksit ve komisyon önizlemesi ile POS onayı ve fiziksel kasa ayrımı.",
    "PANEL-10[cash]": "Has gram borcunun TL karşılığıyla kapatılması ve ekstre bağlantısı.",
    "PANEL-10[gold]": "Has gram borcunun fiziksel altınla kapatılması ve kaynak parti.",
})
CASES["PANEL-14[1366x768,count]"] = "Normal Chrome yönetici ile barkod sayımı, tekrar uyarısı, bitirme ve ayrı stok onayı."
CASES["PANEL-14[1366x768,transfer]"] = "Normal Chrome yönetici ile kaynakta gönderim, yolda stok boşluğu ve hedefte aynı barkod."
CASES["PANEL-14[1366x768,import]"] = "Normal Chrome yönetici ile dört CSV, yazımsız önizleme, açılış ve mükerrer paket."
CASES["PANEL-13[1366x768]"] = "Tek yöneticiyle emanet kabul ve teslim fişleri, müşteri detayında sipariş ve kasa bağlantısı."
CASES["PANEL-12-RECONCILE[1366x768]"] = "Dört parça, iki satırlı satış ve tam iade sonrası beş raporun kaynak bağlantıları."
CASES["PANEL-12[states,branch-2]"] = "Raporun boş ve 503 durumları, tarih aralığı, yetkili ve yabancı şube."
CASES["PANEL-11[1366x768]"] = "Tek yönetici, satış fişi ve Chrome yazdırma çıktısı, test e-belgesi, tedarikçi fişi ve gelen belge bağlantısı."
CASES["PANEL-09C-PURCHASE[return]"] = "Teslim edilmiş stok parçası aynı alış satırından tedarikçiye iade edilir."
CASES["PANEL-09B-LOGIN[legacy-certificate]"] = "Normal Chrome'da eski sağlayıcının kendinden imzalı sertifikası reddedilir."
CASES["PANEL-09B-LOGIN[production]"] = "Loopback OIDC akışı sentetik belirteç üretir ve üretim API'si panel oturumunu reddeder."
for dimensions in ("1440x900", "390x844"):
    CASES[f"PANEL-LOGIN[{dimensions}]"] = (
        "Tek ekran, düğmesiz hareket ve sistem tercihi, yanlış parola uyarısı ve PostgreSQL demo yönetici oturumu."
    )


# Boş bir yerel port seçer, derlenmiş Next.js'i başlatır ve senaryo bitince süreci kapatır.
@contextmanager
def web_server(directory, api_url, *, port=None, extra_env=None):
    with socket.socket() as port_selector:
        if port is not None:
            # Match the listener's handling of connections left by the previous session.
            port_selector.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        port_selector.bind(("127.0.0.1", port or 0))
        port = port_selector.getsockname()[1]

    web = WEB_BUILD
    url = f"http://127.0.0.1:{port}"
    with (Path(directory) / "web.log").open("w+") as log:
        env = os.environ | {"PRICING_API_URL": api_url, "NEXT_TELEMETRY_DISABLED": "1"} | (extra_env or {})
        process = subprocess.Popen(
            ("node", "node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", str(port)),
            cwd=web, env=env, stdout=log, stderr=log,
        )

        # Sunucunun sağlıklı açıldığını HTTP 200 ile bekler. Süreç erken kapanırsa test hata verir.
        def ready():
            if process.poll() is not None:
                raise AssertionError(f"Next.js başlangıç çıkışı {process.returncode}")
            try:
                with urlopen(url, timeout=1) as response:
                    return response.status == 200
            except URLError:
                return False

        try:
            wait_for(ready, "Next.js üretim sunucusu")
            yield url
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            print(Path(log.name).read_text(), end="", flush=True)


# Her örnekte bağımsız ve sentetik DB, üretim API'si ve Next.js süreçlerini açıp Playwright'ı çağırır.
def run_case(case, evidence):
    if case.startswith(("PANEL-", "P03-", "I04-", "C05-")):
        return run_panel_case(case, evidence)
    if not API.is_file() or not (WEB_BUILD / ".next/BUILD_ID").is_file():
        raise Blocked("Release API ve Next.js üretim derlemeleri gerekli.")
    gold_fixture = {"WEB-FLOW": "flow", "WEB-GOLD[refresh]": "refresh", "WEB-GOLD[retention]": "retention"}.get(case)
    if gold_fixture and not TESTS.is_file():
        raise Blocked("GoldAPI taşıma fixture'ı için Release test derlemesi gerekli.")

    with tempfile.TemporaryDirectory(prefix="bkp-web-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            db.migrate()
            db.seed_branches()
            # REST zamanlayıcısını ve gecikmiş GET davranışını kendi taşıma yolunda sınamayı sürdür.
            web_env = {"PRICE_HUB_URL": "off"} if case in ("WEB-01", "WEB-04[older-http]", "WEB-FLOW") else {}
            with db.api(gold_fixture=gold_fixture) as (api, _), web_server(directory, api, extra_env=web_env) as web:
                http(api, "/health/ready", 200, {"status": "ready"})
                # Kursuz örnekte snapshot ekleme. Çevrimdışı güncellik örneklerinde kaynak zamanını 90 saniye eşiğine yakın seç.
                if gold_fixture:
                    wait_for(lambda: public_price(api)["publicationVersion"] == 1, "GoldAPI ilk yayını")
                    equal("Hedef dışında kalan şube", "UNAVAILABLE", public_price(api, "demo-b")["status"])
                    if case == "WEB-FLOW":
                        # Geçici kümede sonraki güncel teslimin yazımını durdur. Okuma yolu açık kalır.
                        db.sql("ALTER TABLE pricing.rate_snapshot ADD CONSTRAINT flow_delay CHECK (raw_amount < 5300)")
                elif case != "WEB-05":
                    age = -78 if case in ("WEB-03", "WEB-04[reconnect]") else -1
                    db.seed_rate(observed=utc_now(age))
                env = db.env | {
                    "WEB_TEST_DB": str(directory),
                    "WEB_BASE_URL": web,
                    "WEB_API_URL": api,
                    "WEB_EVIDENCE_DIR": str(evidence),
                    "WEB_PRICE_API_DLL": str(API),
                    "WEB_GOLD_REFRESH_PATH": str(Path(directory) / "gold-api-refresh"),
                }
                print("ASP.NET Core: Production Kestrel; fiyat deposu: PostgreSQL; sağlayıcı verisi: sentetik.",
                      flush=True)
                result = subprocess.run(
                    ("node", "tests/e2e/price_screens.mjs", case), cwd=ROOT, env=env, timeout=55,
                )
                # Makas senaryolarında ekran sonucu geçince kalıcı snapshot sayısını ve makas geçmişini de kontrol et.
                if result.returncode == 0 and case in ("WEB-02", "WEB-04[older-http]"):
                    equal("PostgreSQL snapshot sayısı ve makas geçmişi", "1|0.01,0.02", db.sql("""
                        SELECT (SELECT count(*) FROM pricing.rate_snapshot WHERE branch_id=1),
                               string_agg(spread::text, ',' ORDER BY version)
                        FROM pricing.price_rule WHERE branch_id=1
                        """))
                if result.returncode == 0 and gold_fixture == "flow":
                    equal("Eski ve toparlanan yayın", "2", db.sql("SELECT count(*) FROM pricing.rate_snapshot WHERE branch_id=1"))
                elif result.returncode == 0 and gold_fixture:
                    verify_gold_fixture(db, directory, gold_fixture)
                return result.returncode
        finally:
            db.control("stop", check=False)


def run_panel_case(case, evidence):
    production = case in ("P03-PRODUCTION", "PANEL-09B-LOGIN[production]")
    demo_login = case.startswith("PANEL-LOGIN[")
    documents = case.startswith("PANEL-11")
    store_day = case.startswith(("PANEL-09B", "PANEL-09C", "PANEL-10", "PANEL-11", "PANEL-12", "PANEL-13", "PANEL-14")) and not case.endswith("[legacy-certificate]")
    with tempfile.TemporaryDirectory(prefix="bkp-panel-", dir="/tmp") as directory:
        with panel_fixture(directory, web_server, production_api=production, market=case.startswith("PANEL-MARKET"),
                           roles=case.startswith("PANEL-ROLES") or case.endswith("[legacy-certificate]"),
                           store_day=store_day, documents=documents, demo_login=demo_login) as (db, provider, api, web):
            http(api, "/health/ready", 200, {"status": "ready"})
            if case in ("P03-BRANCHES", "P03-PUBLISH", "P03-CONFLICT", "P03-RATE[connection]", "P03-READ") or case.startswith("PANEL-ROLES"):
                db.seed_rate()
            if case.startswith("PANEL-TV"):
                db.seed_rate()
            if case.startswith("PANEL-MARKET"):
                db.seed_rate()
                db.sql("""
                    INSERT INTO pricing.market_quote (branch_id, symbol, direction, amount, observed_at, received_at)
                    SELECT 1, symbol, direction, amount, now() - make_interval(secs => age), now()
                    FROM (VALUES ('XAU_FINE_GRAM','BUY',4900,1), ('USD_TRY','BUY',34.10,1),
                                 ('USD_TRY','SELL',34.30,1), ('XAG_GRAM','BUY',48,120),
                                 ('XAG_GRAM','SELL',49,120)) AS prices(symbol,direction,amount,age)
                    """, role="bilsoft_migration")
            if case == "P03-PUBLISH" or case.startswith("PANEL-MARKET"):
                db.seed_rate(business=BUSINESS_B, branch=2, amount=6000)
            if case == "P03-RATE[stale]":
                db.seed_rate(business=BUSINESS_A, branch=3, amount=5000, observed=utc_now(-91))
            if case.startswith("PANEL-10"):
                db.seed_rate()
                refresh_commerce_rates(db)
            if case == "C05-UI[overnight]":
                db.sql("""
                    INSERT INTO cash.register_day (branch_id, id, business_date, opening_amount, opened_by, opened_at)
                    VALUES (1, gen_random_uuid(), (now() AT TIME ZONE 'Europe/Istanbul')::date - 1,
                            2000, 'fixture-cashier', now() - interval '1 day')
                    """, role="bilsoft_migration")
            before = db.persisted_rows()
            env = db.env | {
                "WEB_BASE_URL": web, "WEB_API_URL": api, "WEB_EVIDENCE_DIR": str(evidence),
                "WEB_PRICE_API_DLL": str(API), "PANEL_FIXTURE_TOKEN": provider.jwt("fixture-a"),
                "PANEL_FIXTURE_WRONG_AUD": provider.jwt("fixture-a", audience="other-api"),
            }
            print(f"Next.js: production; Kestrel: {'Production' if production else 'Testing/JWT'}; "
                  f"PostgreSQL ve {'loopback HTTP' if store_day or demo_login else 'HTTPS'} OIDC sentetik.", flush=True)
            if demo_login:
                from panel_fixture import BUSINESS_ADMIN, DEMO_EMAIL
                equal("PostgreSQL hesabı", f"{DEMO_EMAIL}|active|t", db.sql(f"""
                    SELECT email, status, business_admin FROM access_admin.account
                    WHERE business_id = '{BUSINESS_A}' AND subject = '{BUSINESS_ADMIN}'
                    """, role="bilsoft_migration"))
                env.update(PANEL_DEMO_EMAIL=DEMO_EMAIL, PANEL_DEMO_PASSWORD=provider.demo_password)
                script = "panel_login_screens"
            elif documents:
                from document_samples import seed_document_samples
                from panel_fixture import BUSINESS_ADMIN
                refresh_commerce_rates(db)
                env["PANEL_DOCUMENT_PATHS"] = json.dumps(seed_document_samples(api, provider.jwt(BUSINESS_ADMIN)))
                script = "document_screens"
            elif case.startswith("PANEL-14"):
                script = "stock_operations_screens"
            elif case.startswith("PANEL-13"):
                # Extended workshop transactions use branch 3, not the default fixture branch.
                db.sql("""
                    INSERT INTO pricing.market_quote (branch_id, symbol, direction, amount, observed_at, received_at)
                    VALUES (3, 'XAU_FINE_GRAM', 'BUY', 800, now(), now())
                    """, role="bilsoft_migration")
                script = "workshop_screens"
            elif case.startswith("PANEL-10"):
                script = "payment_screens"
            elif case.startswith(("PANEL-09B", "PANEL-09C", "PANEL-12")):
                script = "store_day_screens"
            elif case.startswith("PANEL-ROLES"):
                script = "role_screens"
            elif case.startswith("PANEL-MARKET"):
                script = "market_screens"
            elif case.startswith(("PANEL-TV", "PANEL-STOCK", "I04-")):
                script = "inventory_screens"
            elif case.startswith("PANEL-SALE"):
                script = "sale_screens"
            elif case.startswith("PANEL-ACCOUNTS"):
                script = "account_screens"
            elif case.startswith("PANEL-GOLD"):
                script = "gold_screens"
            elif case.startswith(("PANEL-CASH", "C05-")):
                script = "cash_screens"
            else:
                script = "panel_access" if case in PANEL_ACCESS_CASES else "panel_screens"
            result = subprocess.run(("node", f"tests/e2e/{script}.mjs", case), cwd=ROOT, env=env, timeout=50)
            if result.returncode == 0 and case in PANEL_ACCESS_CASES:
                after = db.persisted_rows()
                if case in ("P03-PUBLISH", "P03-CONFLICT"):
                    versions = [2] if case == "P03-PUBLISH" else [2, 3]
                    equal("Denetim kaydı şubesi ve sürümü", [[1, version] for version in versions],
                          [[row["branch_id"], row["rule_version"]] for row in after["audits"]])
                    equal("Kur snapshot'ları aynı", before["rates"], after["rates"])
                else:
                    equal("Şube, kural, yayın, kur ve denetim satırları aynı", True, before == after)
            return result.returncode


def verify_gold_fixture(db, directory, scenario):
    if scenario == "refresh":
        time.sleep(1.1)
    expected_requests = 2 if scenario == "refresh" else 7
    expected_rates = "5210.12,5300.37" if scenario == "refresh" else "5210.12"
    equal("GoldAPI istek adedi", str(expected_requests), (Path(directory) / "gold-api-requests").read_text())
    equal("PostgreSQL ham gram kurları", expected_rates, db.sql("""
        SELECT string_agg(raw_amount::text, ',' ORDER BY observed_at) FROM pricing.rate_snapshot WHERE branch_id=1
        """))
    output = (Path(directory) / "api.log").read_text()
    equal("Test anahtarı API kaydında yok", False, "gold-api-fixture-only" in output)


# Senaryo çıkışını başarı, hata veya eksik önkoşul olarak yorumlar ve istenirse JSON raporu yazar.
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    start = time.monotonic()
    evidence = args.evidence.resolve()
    print(f"{args.case} | Beklenen: {CASES[args.case]}", flush=True)
    try:
        code = run_case(args.case, evidence)
    except (Blocked, FileNotFoundError, PermissionError) as error:
        print(f"Bloke: {error}", file=sys.stderr)
        code = 2
    except (AssertionError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Kaldı: {error}", file=sys.stderr)
        code = 1
    status = "Geçti" if code == 0 else "Bloke" if code == 2 else "Kaldı"
    print(f"{args.case} | {status}", flush=True)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps({
            "name": args.case, "expected": CASES[args.case], "status": status, "exitCode": code,
            "durationSeconds": round(time.monotonic() - start, 3),
            "attachments": [os.path.relpath(path, args.report.parent) for path in sorted(evidence.glob("*"))],
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    sys.exit(code)


if __name__ == "__main__":
    main()
