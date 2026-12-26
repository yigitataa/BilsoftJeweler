"""Check stage 09 with production pricing code, PostgreSQL and controlled GoldAPI transport."""
import argparse
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from postgres_gold import fixtures, gold, input_for, prepare, record
from postgres_inventory import call as inventory, product, receipt
from postgres_pricing import APP_ROLE, BUSINESS_A, BUSINESS_B, MIGRATION_ROLE, Blocked, Cluster, equal, http, public_price, utc_now, wait_for
from postgres_sales import MANAGER, VIEWER, payload, sales

MIGRATION = "db/migrations/008_market_prices.sql"
PATH = "/api/v2/public/stores/{slug}/prices"
ADMIN = "/api/v1/admin/branches/{branch}/market-prices"
GOLD = "XAU_FINE_GRAM"
SILVER = "XAG_GRAM"
USD = "USD_TRY"
EUR = "EUR_TRY"


def market(api, slug="demo"):
    return http(api, PATH.format(slug=slug), 200)


def sides(api, symbol, slug="demo"):
    return [
        [price["direction"], price["status"], price["amount"], price["publicationVersion"]]
        for price in market(api, slug)["prices"] if price["symbol"] == symbol
    ]


def expected(status, buy, sell, version=1):
    return [["BUY", status, buy, version], ["SELL", status, sell, version]]


def admin(api, action="", *, status=200, subject=MANAGER, branch=1, body=None):
    return http(api, ADMIN.format(branch=branch) + action, status, body=body,
                headers={"X-Test-Subject": subject} if subject else None, method="GET" if not action else "PUT")


def manual(symbol=GOLD, direction="SELL", unit="TRY_PER_FINE_GRAM", **fields):
    return {"symbol": symbol, "direction": direction, "unit": unit, "amount": "5222.50",
            "reason": "Sentetik 09 denetim gerekçesi", "validForSeconds": 60, "expectedVersion": 0} | fields


def layout(db):
    equal("Üç RLS tablosu", "market_manual,market_quote,market_selection", db.sql("""
        SELECT string_agg(relname, ',' ORDER BY relname) FROM pg_class
        WHERE relnamespace = 'pricing'::regnamespace AND relkind = 'r' AND relrowsecurity AND relname LIKE 'market_%'
        """))
    equal("Yeni tablolar boş", "0|0|0", db.sql("""
        SELECT (SELECT count(*) FROM pricing.market_quote), (SELECT count(*) FROM pricing.market_manual),
               (SELECT count(*) FROM pricing.market_selection)
        """))


def migration(db):
    db.migrate(market=False)
    fixtures(db)
    db.seed_rate()
    before = db.persisted_rows()
    with db.api() as (api, _):
        old = public_price(api)
        http(api, "/health/ready", 503)
        db.file(MIGRATION, MIGRATION_ROLE)
        http(api, "/health/ready", 200)
        layout(db)
        equal("08 kalıcı fiyat satırları aynı", before, db.persisted_rows())
        equal("v1 JSON alanları ve fiyat aynı", old, public_price(api))
        equal("v2 kayıtlı has gram satışı", ["SELL", "FRESH", "5050.00", 1], sides(api, GOLD)[1])


def stage(db, name, at):
    path = db.directory / "market-provider-phase"
    temporary = path.with_suffix(".temp")
    temporary.write_text(f"{name} {at}\n")
    temporary.replace(path)


def deliveries(db, phase):
    path = db.directory / "market-provider-deliveries"
    return {line.split()[1] for line in path.read_text().splitlines()
            if line.startswith(phase + " ")} if path.is_file() else set()


def feed(db, api, mode, at):
    initial = {"wrong-unit": "wrong-unit", "wrong-pair": "wrong-pair", "crossed": "crossed",
               "outage": "silver-outage", "reconnect": "silver-outage"}.get(mode, "baseline")
    wait_for(lambda: len(deliveries(db, initial)) == 4, f"{initial} · dört kontrollü GoldAPI rotası")
    http(api, "/health/ready", 200)
    state = "CHECKING" if mode == "delayed" else "FRESH"
    wait_for(lambda: sides(api, EUR)[0][3] == 1, "İlk EUR yayını")
    equal("Has gram", expected(state, "4900.00", "5050.00"), sides(api, GOLD))
    equal("EUR yönleri", expected(state, "36.75", "36.95"), sides(api, EUR))
    equal("USD yönleri", expected("UNAVAILABLE", None, None, None) if mode in ("wrong-pair", "crossed") else
          expected(state, "34.10", "34.30"), sides(api, USD))
    equal("Gümüş yönleri", expected("UNAVAILABLE", None, None, None) if mode in ("wrong-unit", "outage", "reconnect") else
          expected(state, "48.00", "49.00"), sides(api, SILVER))
    equal("Kontrollü kaynak yolları", ["/api/price/XAG/TRY", "/api/price/XAU/TRY", "/api/rates/EUR/TRY", "/api/rates/USD/TRY"],
          sorted(deliveries(db, initial)))
    quote = next(p for p in market(api)["prices"] if p["symbol"] == USD and p["direction"] == "BUY")
    if quote["status"] != "UNAVAILABLE":
        equal("Sağlayıcı etiketleri", ["GOLDAPI", "PROVIDER", "TRY_PER_USD"], [quote["source"], quote["sourceKind"], quote["unit"]])
    if mode in ("duplicate", "older", "reconnect"):
        next_at = at + 1 if mode == "reconnect" else at - 1 if mode == "older" else at
        phase = "updated" if mode == "reconnect" else mode
        stage(db, phase, next_at)
        wait_for(lambda: len(deliveries(db, phase)) == 4, f"{phase} · dört kontrollü GoldAPI rotası")
        if mode == "reconnect":
            wait_for(lambda: sides(api, EUR)[0][3] == 2, "Yeniden bağlantı EUR yayını")
            equal("Gümüş yeniden bağlandı", expected("FRESH", "55.00", "56.00"), sides(api, SILVER))
            equal("Altın ve USD yeni gözlemde", [expected("FRESH", "4900.00", "5155.00", 2),
                  expected("FRESH", "35.10", "35.30", 2)], [sides(api, GOLD), sides(api, USD)])
        else:
            equal("Aynı/eski kaynak zamanı ilk yayını korudu", [expected("FRESH", "4900.00", "5050.00"),
                  expected("FRESH", "48.00", "49.00"), expected("FRESH", "34.10", "34.30")],
                  [sides(api, GOLD), sides(api, SILVER), sides(api, USD)])
            equal("Kabul edilen ham altın gözlem sayısı", "1", db.sql("SELECT count(*) FROM pricing.rate_snapshot"))
    if mode == "budget":
        wait_for(lambda: "GoldAPI request limit" in (db.directory / "api.log").read_text(), "Ortak istek bütçesi")
        time.sleep(1.15)
        equal("Dört çiftin toplam HTTP isteği", 5, len((db.directory / "market-provider-deliveries").read_text().splitlines()))
    if mode == "fresh":
        for symbol, buy, sell in (("XAU_QUARTER", "7827.81", "8218.97"),
                                  ("XAU_HALF", "15705.62", "16237.94"),
                                  ("XAU_FULL", "31461.24", "32475.88")):
            rows = [p for p in market(api)["prices"] if p["symbol"] == symbol]
            equal(symbol + " kural, birim ve kaynak zamanı", [
                [buy, "RULE", "ZIYNET_RULE", "TRY_PER_PIECE", quote["observedAt"]],
                [sell, "RULE", "ZIYNET_RULE", "TRY_PER_PIECE", quote["observedAt"]],
            ], [[p["amount"], p["sourceKind"], p["source"], p["unit"], p["observedAt"]] for p in rows])
    equal("Sağlayıcı anahtarı logda yok", False, "market-provider-fixture-only" in (db.directory / "api.log").read_text())


def assert_public_fields(api, status):
    snapshot = market(api)
    equal("v2 kamu üst alanları", ["prices", "serverTime", "streamVersion"], sorted(snapshot))
    equal("Yedi seçili kalem, iki yön", 14, len(snapshot["prices"]))
    equal("Kamu satırı alanları", sorted(["symbol", "name", "unit", "direction", "status", "amount", "source",
          "sourceKind", "observedAt", "freshUntil", "publicationVersion", "prerequisite"]), sorted(snapshot["prices"][0]))
    quarter = next(price for price in snapshot["prices"] if price["symbol"] == "XAU_QUARTER")
    equal("Ziynet eksik kuralı", ["UNAVAILABLE", None, "Onaylı ziynet alış ve satış kuralı gerekiyor."],
          [quarter["status"], quarter["amount"], quarter["prerequisite"]])
    gold_sell = next(price for price in snapshot["prices"] if price["symbol"] == GOLD and price["direction"] == "SELL")
    equal("Manuel kaynak ve diğer kamu alanları", status, [gold_sell["source"], gold_sell["sourceKind"]])


def isolate(db, api):
    db.seed_rate()
    db.seed_rate(BUSINESS_B, 2, 6000)
    second = market(api, "demo-b")["prices"]
    old = public_price(api)
    admin(api, status=401, subject=None)
    admin(api, status=404, branch=2)
    admin(api, subject=VIEWER)
    admin(api, "/manual", status=404, subject=VIEWER, body=manual())
    admin(api, "/manual", status=404, branch=2, body=manual())
    admin(api, "/manual", body=manual())
    admin(api, "/manual", status=409, body=manual())
    equal("A v2 has gram satış manuel", ["SELL", "FRESH", "5222.50", 1], sides(api, GOLD)[1])
    assert_public_fields(api, ["BRANCH_MANUAL", "MANUAL"])
    equal("v1 aynı alan ve tutar", old, public_price(api))
    equal("B bütün v2 satırları aynı", second, market(api, "demo-b")["prices"])
    equal("Aktör, gerekçe, fiyat, yön ve geçerlilik denetim satırında",
          "fixture-a|Sentetik 09 denetim gerekçesi|5222.50|SELL|00:01:00", db.sql("""
            SELECT changed_by, reason, amount, direction, expires_at - changed_at FROM pricing.market_manual
          """))
    equal("Bağlam olmadan RLS manuel satırı kapalı", "0", db.sql("SELECT count(version) FROM pricing.market_manual", role=APP_ROLE))
    equal("Uygulama rolü gerekçeyi okuyamaz", 1,
          db.sql("SELECT reason FROM pricing.market_manual", role=APP_ROLE, check=False).returncode)
    admin(api, "/selection", body={"symbols": [EUR], "expectedVersion": 0})
    admin(api, "/selection", status=409, body={"symbols": [GOLD], "expectedVersion": 0})
    equal("A yalnız seçili EUR", [EUR, EUR], [price["symbol"] for price in market(api)["prices"]])
    equal("B seçimi aynı", second, market(api, "demo-b")["prices"])
    equal("Panel seçilmeyen kalemleri de görür", 14, len(admin(api)["prices"]))
    http(api, PATH.format(slug="bilinmeyen"), 404)


def bad_manual(db, api, key, value):
    admin(api, "/manual", status=400, body=manual(**{key: value}))
    equal("Manuel denetim satırı oluşmadı", "0", db.sql("SELECT count(*) FROM pricing.market_manual"))


def expiry(db, api, mode):
    if mode == "auto":
        db.seed_rate()
    elif mode == "stale":
        db.seed_rate(observed=utc_now(-120))
    admin(api, "/manual", body=manual(validForSeconds=2))
    equal("Manuel süre dolmadan", ["SELL", "FRESH", "5222.50", 1], sides(api, GOLD)[1])
    time.sleep(2.1)
    want = ["SELL", "FRESH", "5050.00", 1] if mode == "auto" else ["SELL", "UNAVAILABLE", None, None]
    equal("Manuel süre doldu", want, sides(api, GOLD)[1])
    equal("Sürüm ve geçmiş saklandı", [{"direction": "SELL", "symbol": GOLD, "version": 1}], admin(api)["manualVersions"])
    if mode == "stale":
        db.seed_rate(observed=utc_now(-1), publication=2)
        equal("Yeni taze otomatik fiyat geri döner", ["SELL", "FRESH", "5050.00", 2], sides(api, GOLD)[1])


def race(db, api):
    with ThreadPoolExecutor(max_workers=2) as executor:
        tasks = [executor.submit(http, api, ADMIN.format(branch=1) + "/manual", None,
                 method="PUT", body=manual(amount=amount), headers={"X-Test-Subject": MANAGER})
                 for amount in ("5100.01", "5200.02")]
        equal("İki yazarın HTTP kodları", [200, 409], sorted(task.result()[0] for task in tasks))
    equal("Tek denetim sürümü", "1", db.sql("SELECT count(*) FROM pricing.market_manual"))


def commerce(db, api):
    customer, piece = prepare(api)
    completed_sale = sales(api, "", 201, data=payload(piece))
    purchase = record(api, input_for(customer), 201)
    another = inventory(api, "/pieces", 201, data=receipt(product(api, sku="MARKET-TRADE")))
    trade = record(api, input_for(customer, another["barcode"]), 201)
    sale_id = completed_sale["id"]
    trade_id = trade["id"]
    def snapshot(expected_live_price):
        # Üst seviyedeki alış önerisi değişir. Fişlerdeki fiyatlar ve stok geçmişi sabit kalır.
        summary = gold(api)
        equal("Güncel has gram alış önerisi", expected_live_price, summary.pop("pricePerFineGram"))
        return [sales(api, f"/{sale_id}", subject=MANAGER), summary, gold(api, f"/trades/{trade_id}"),
                db.sql(f"SELECT agreed_amount FROM gold.receipt WHERE id = '{purchase['id']}'")]
    before = snapshot("800.00")
    db.seed_rate(amount=9200)
    admin(api, "/manual", body=manual(amount="8000.01"))
    admin(api, "/manual", body=manual(direction="BUY", amount="7000.01"))
    after = snapshot("7000.01")
    equal("Tamamlanmış satış, hurda ve takas yanıtları aynı", before, after)


FEED = ("fresh", "delayed", "duplicate", "older", "wrong-unit", "wrong-pair", "crossed", "outage", "reconnect", "budget")
BAD = {
    "unit[TRY_PER_PIECE]": ("unit", "TRY_PER_PIECE"),
    "direction[SPOT]": ("direction", "SPOT"),
    "amount[12.345]": ("amount", "12.345"),
    "duration[0s]": ("validForSeconds", 0),
    "duration[86401s]": ("validForSeconds", 86401),
    "reason[empty]": ("reason", " "),
}
CASES = {
    "R09-MIGRATION[existing]": "008, 08 verisine uygulanır; v1 ve geçerli mevcut yayın korunur.",
    "R09-ISOLATION": "A/B üyeliği, manuel kaydı, RLS, v1/v2 sözleşmesi ve seçili kamu kalemleri.",
    "R09-RACE": "Aynı sürümle iki manuel yazımda 200/409 ve tek denetim kaydı.",
    "R09-COMMERCE": "Otomatik ve manuel değişimde tamamlanmış satış, hurda ve takas aynıdır.",
    **{f"R09-FEED[{mode}]": f"Kontrollü GoldAPI teslimi ve PostgreSQL yön/güncellik/sürüm davranışı ({mode})." for mode in FEED},
    **{f"R09-INPUT[{label}]": f"Manuel fiyat girdisi 400 ve yazım yok ({label})." for label in BAD},
    **{f"R09-EXPIRY[{mode}]": f"Manuel fiyat sürümü kalır, süresi dolunca geçerli otomatik duruma dönülür ({mode})."
       for mode in ("auto", "stale", "missing")},
}


def run(case):
    with tempfile.TemporaryDirectory(prefix="bkp-09-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            if case == "R09-MIGRATION[existing]":
                return migration(db)
            db.migrate()
            fixtures(db)
            if case.startswith("R09-FEED"):
                mode = case.split("[", 1)[1][:-1]
                phase = {"wrong-unit": "wrong-unit", "wrong-pair": "wrong-pair", "crossed": "crossed",
                         "outage": "silver-outage", "reconnect": "silver-outage"}.get(mode, "baseline")
                observed = int(time.time()) - (110 if mode == "delayed" else 5)
                stage(db, phase, observed)
                if mode == "fresh":
                    for symbol, discount, premium in (("QUARTER", "50", "100"), ("HALF", "50", "0"), ("FULL", "50", "0")):
                        prefix = f"JewelleryPrices__XAU_{symbol}__"
                        db.env.update({prefix + "Approved": "true", prefix + "BuyDiscountTry": discount,
                                       prefix + "SellPremiumTry": premium})
                if mode == "budget":
                    db.env["MarketFixture__RequestLimit"] = "5"
                with db.api(gold_fixture="market") as (api, _):
                    return feed(db, api, mode, observed)
            with db.api(fixture=True) as (api, _):
                if case.startswith("R09-INPUT"):
                    return bad_manual(db, api, *BAD[case.split("[", 1)[1][:-1]])
                if case.startswith("R09-EXPIRY"):
                    return expiry(db, api, case.split("[", 1)[1][:-1])
                {"R09-ISOLATION": isolate, "R09-RACE": race, "R09-COMMERCE": commerce}[case](db, api)
        finally:
            db.control("stop", check=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    args = parser.parse_args()
    print(f"{args.case} | Beklenen {CASES[args.case]}", flush=True)
    try:
        run(args.case)
    except Blocked as error:
        print(f"{args.case} | Bloke | {error}", file=sys.stderr)
        sys.exit(77)
    print(f"{args.case} | Geçti", flush=True)
