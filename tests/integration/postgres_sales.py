"""Run the single-piece sale and full refund contract against PostgreSQL and the API."""

import argparse
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from postgres_cash import call as cash, close, fixtures as cash_fixtures, start
from postgres_inventory import call as inventory, product, receipt, seed_legacy_stock
from postgres_pricing import APP_ROLE, MIGRATION_ROLE, ROOT, Blocked, Cluster, equal, http, wait_for

MIGRATION = "db/migrations/005_sales.sql"
CASHIER = "fixture-cashier"
MANAGER = "fixture-a"
VIEWER = "fixture-a-viewer"


def sales(api, path="", status=200, *, subject=CASHIER, branch=1, data=None):
    return http(api, f"/api/v1/admin/branches/{branch}/sales{path}", status,
                method="GET" if data is None else "POST", body=data,
                headers={"X-Test-Subject": subject} if subject else None)


def refund(api, sale, status=201, **kwargs):
    return sales(api, f"/{sale['id']}/refund", status, data={}, subject=kwargs.pop("subject", MANAGER), **kwargs)


def fixtures(db):
    cash_fixtures(db)
    db.sql("""
        UPDATE pricing.branch_membership SET can_write_catalog = true, can_receive_stock = true
        WHERE subject IN ('fixture-a', 'fixture-b');
        """, role=MIGRATION_ROLE)


def receive(api, **overrides):
    item = product(api, **overrides)
    piece = inventory(api, "/pieces", 201, data=receipt(item))
    return item, piece


def payload(piece):
    return {"requestId": str(uuid4()), "barcode": piece["barcode"], "expectedAmount": "1250.00"}


def counts(db, expected):
    equal("Stok | satış | satır | iade | giriş | çıkış | geri giriş | tahsilat | nakit iade", expected, db.sql("""
        SELECT (SELECT count(*) FROM inventory.piece WHERE active_sale_id IS NULL),
               (SELECT count(*) FROM sales.sale), (SELECT count(*) FROM sales.sale_line),
               (SELECT count(*) FROM sales.refund),
               count(*) FILTER (WHERE kind = 'received'), count(*) FILTER (WHERE kind = 'sold'),
               count(*) FILTER (WHERE kind = 'returned'),
               (SELECT count(*) FROM cash.movement WHERE kind = 'sale_cash'),
               (SELECT count(*) FROM cash.movement WHERE kind = 'refund_cash')
        FROM inventory.stock_movement
        """, role=MIGRATION_ROLE))


def available(api, barcode):
    return inventory(api, f"/pieces/{barcode}")["available"]


def verify_layout(db, expected):
    equal("Yeni RLS tabloları", "refund,sale,sale_line", db.sql("""
        SELECT string_agg(relname, ',' ORDER BY relname) FROM pg_class
        WHERE relnamespace = 'sales'::regnamespace AND relkind = 'r' AND relrowsecurity
          AND relname IN ('sale', 'sale_line', 'refund')
        """))
    counts(db, expected)


def existing(db):
    db.migrate(sales=False)
    fixtures(db)
    db.seed_rate()
    prices = db.persisted_rows()
    seed_legacy_stock(db)
    with db.api(fixture=True) as (api, _):
        day = start(api)
        closed = close(api, day, "2000.00")
        membership = db.sql("SELECT row_to_json(m) FROM pricing.branch_membership m ORDER BY subject, branch_id")
        db.file(MIGRATION, MIGRATION_ROLE)
        verify_layout(db, "1|0|0|0|1|0|0|0|0")
        equal("Fiyat ve izinler korundu", [prices, membership], [db.persisted_rows(), db.sql(
            "SELECT row_to_json(m) FROM pricing.branch_membership m ORDER BY subject, branch_id")])
        equal("05 kapanışı korundu", closed, cash(api)["day"])
        db.file("db/migrations/006_accounts.sql", MIGRATION_ROLE)
        db.file("db/migrations/012_purchase_documents_and_sale_baskets.sql", MIGRATION_ROLE)
        equal("04 parçası barkodla ve eski fiyatla satışa hazır", [True, "1250.00", "2.3125"], [
            inventory(api, "/pieces/BK-D000001")[key] for key in ("available", "salePriceTry", "fineGrams")])


def demo(db, api):
    _, piece = receive(api)
    data = payload(piece)
    day = start(api, subject=CASHIER)
    quote = inventory(api, f"/pieces/{piece['barcode']}", subject=CASHIER)
    equal("Şube barkod aramasındaki ödeme ve parça bilgileri",
          ["Gümüş kolye ucu", "BK-D000001", 925, "2.500", "2.3125", "1250.00", True],
          [quote[key] for key in ("productName", "barcode", "fineness", "physicalGrams", "fineGrams", "salePriceTry", "available")])
    sale = sales(api, status=201, data=data)
    equal("Satış tutarı, kasa günü ve parça durumu", ["1250.00", day["id"], "3250.00", False],
          [sale["amount"], sale["cashDayId"], cash(api)["day"]["expectedCash"], available(api, piece["barcode"])])
    equal("Aynı anahtar: aynı satış cevabı", sale, sales(api, data=data))
    equal("Aynı anahtar ve farklı barkod", "sale_conflict", sales(api, status=409, data=data | {"barcode": "BK-D999999"})["status"])
    equal("Yeni anahtarla aynı fiziksel parça", "piece_unavailable",
          sales(api, status=409, data=payload(piece))["status"])
    counts(db, "0|1|1|0|1|1|0|1|0")
    equal("Yönetici asıl satış kaydını okur", {"sale": sale, "refund": None}, sales(api, f"/{sale['id']}", subject=MANAGER))
    returned = refund(api, sale)
    equal("İade satışa ve bugünkü kasaya bağlı", [sale["id"], day["id"], "1250.00"],
          [returned["saleId"], returned["cashDayId"], returned["amount"]])
    equal("İade sonrası stok, fiziksel kasa ve kart", [True, "2000.00", "0.00"],
          [available(api, piece["barcode"]), cash(api)["day"]["expectedCash"], cash(api)["day"]["cardTotal"]])
    equal("Çift iade", "already_refunded", refund(api, sale, 409)["status"])
    equal("Tam iade sonrası geçmiş sorgusu", {"sale": sale, "refund": returned}, sales(api, f"/{sale['id']}", subject=MANAGER))
    closed = close(api, day, "2000.00")
    equal("Kapanış, bağlanan hareketler", ["2000.00", ["refund_cash", "sale_cash"], [sale["id"]]],
          [closed["countedCash"], sorted(item["kind"] for item in closed["movements"]),
           sorted({item["reference"] for item in closed["movements"]})])
    equal("Kapalı kasada yeni satış", "cash_closed", sales(api, status=409, data=payload(piece))["status"])
    equal("Kapalı kasada özgün isteğe aynı satış", sale, sales(api, data=data))
    counts(db, "1|1|1|1|1|1|1|1|1")
    equal("Satış, stok hareketi ve kasa tahsilatı ile iadenin kalıcı bağlantıları", "1|1", db.sql("""
        SELECT count(*) FILTER (WHERE s.id = paid.id AND paid.kind = 'sale_cash' AND paid.amount = l.amount
                    AND paid.operation_reference = s.id::text AND sm.kind = 'sold'),
               count(*) FILTER (WHERE r.id = back.id AND back.kind = 'refund_cash' AND back.amount = l.amount
                    AND back.operation_reference = s.id::text AND sm.kind = 'returned')
        FROM sales.sale s JOIN sales.sale_line l ON (l.branch_id, l.sale_id) = (s.branch_id, s.id)
        JOIN sales.refund r ON (r.branch_id, r.sale_id) = (l.branch_id, l.sale_id)
        JOIN inventory.stock_movement sm ON (sm.branch_id, sm.sale_id, sm.piece_id) = (l.branch_id, l.sale_id, l.piece_id)
        JOIN cash.movement paid ON (paid.branch_id, paid.id) = (s.branch_id, s.id)
        JOIN cash.movement back ON (back.branch_id, back.id) = (r.branch_id, r.id)
        """))


def auth(db, api):
    _, piece = receive(api)
    data = payload(piece)
    start(api)
    sales(api, status=401, subject=None)
    sales(api, status=401, data=data, subject=None)
    equal("Salt okuma ve kasiyer izinleri", [{"canSell": False, "canReturn": False}, {"canSell": True, "canReturn": False}],
          [sales(api, subject=subject) for subject in (VIEWER, CASHIER)])
    sales(api, status=403, data=data, subject=VIEWER)
    sales(api, status=404, data=data, branch=2)
    sales(api, status=404, data=data, branch=2, subject="fixture-b")
    inventory(api, f"/pieces/{piece['barcode']}", 404, branch=2, subject="fixture-b")
    counts(db, "1|0|0|0|1|0|0|0|0")
    sale = sales(api, status=201, data=data)
    for subject, branch, expected in ((CASHIER, 1, 403), (VIEWER, 1, 403), (MANAGER, 2, 404), ("fixture-b", 2, 404)):
        sales(api, f"/{sale['id']}", expected, branch=branch, subject=subject)
        refund(api, sale, expected, branch=branch, subject=subject)
    refund(api, sale, 401, subject=None)
    equal("Kapsamsız SQL özel satırları", "0|0", db.sql(
        "SELECT (SELECT count(*) FROM sales.sale), (SELECT count(*) FROM sales.sale_line)", role=APP_ROLE))
    equal("Başka şubeye ayarlanmış doğrudan SQL", "0", db.sql("""
        BEGIN; SET LOCAL pricing.branch_id = '1'; SET LOCAL pricing.auth_subject = 'fixture-b';
        SELECT count(*) FROM sales.sale;
        """, role=APP_ROLE))
    denied = db.sql("""
        BEGIN; SET LOCAL pricing.branch_id = '1'; SET LOCAL pricing.auth_subject = 'fixture-a-viewer';
        INSERT INTO sales.sale (branch_id, id, request_id, actor_subject)
        VALUES (1, gen_random_uuid(), gen_random_uuid(), 'fixture-a-viewer');
        """, role=APP_ROLE, check=False)
    equal("Doğrudan yazma reddi SQLSTATE 42501", True, denied.returncode != 0 and "42501" in denied.stderr)
    counts(db, "0|1|1|0|1|1|0|1|0")


def day_change(db, api, clockfile):
    item, piece = receive(api)
    data = payload(piece)
    day = start(api)
    sale = sales(api, status=201, data=data)
    replacement = clockfile.with_suffix(".tmp")
    replacement.write_text("2026-12-03T21:00:00Z")
    replacement.replace(clockfile)
    equal("Önceki gün açıkken satış tekrarı özgün sonuç", sale, sales(api, data=data))
    equal("Önceki gün açıkken iade engellenir", "previous_day_open", refund(api, sale, 409)["status"])
    closed = close(api, day, "3250.00")
    today = start(api)
    db.sql(f"UPDATE inventory.product SET sale_price_try=1450.00 WHERE id='{item['id']}'", role=MIGRATION_ROLE)
    returned = refund(api, sale)
    equal("İstanbul iş günleri ve geçmiş fiyat", ["2026-12-03", "2026-12-04", "1250.00", today["id"]],
          [sale["businessDate"], returned["businessDate"], returned["amount"], returned["cashDayId"]])
    equal("Bugünkü kasadaki hareket ve bakiye", ["refund_cash", "750.00"],
          [cash(api)["day"]["movements"][0]["kind"], cash(api)["day"]["expectedCash"]])
    equal("Eski kapanış ve tahsilat korunmuş", "3250.00|3250.00|sale_cash|1250.00", db.sql(f"""
        SELECT d.counted_amount, d.closing_expected_amount, m.kind, m.amount FROM cash.register_day d
        JOIN cash.movement m ON (m.branch_id, m.day_id) = (d.branch_id, d.id)
        WHERE d.id = '{closed['id']}'
        """))
    counts(db, "1|1|1|1|1|1|1|1|1")


def price_change(db, api):
    item, piece = receive(api)
    data = payload(piece)
    equal("Açık kasa yok", "cash_not_open", sales(api, status=409, data=data)["status"])
    start(api)
    db.sql(f"UPDATE inventory.product SET sale_price_try=1450.00 WHERE id='{item['id']}'", role=MIGRATION_ROLE)
    equal("Eski onay tutarı", "price_changed", sales(api, status=409, data=data)["status"])
    counts(db, "1|0|0|0|1|0|0|0|0")
    changed = data | {"expectedAmount": "1450.00"}
    sale = sales(api, status=201, data=changed)
    equal("Sunucudaki kart fiyatı", "1450.00", sale["amount"])
    equal("Farklı onay tutarıyla aynı anahtar", "sale_conflict", sales(api, status=409, data=data)["status"])
    refund(api, sale)
    next_sale = sales(api, status=201, data=changed | {"requestId": str(uuid4())})
    equal("Aynı parça yeni satışa bağlanır", True, sale["id"] != next_sale["id"])
    equal("Eski iade yeni satışı etkilemez", "already_refunded", refund(api, sale, 409)["status"])
    counts(db, "0|2|2|1|1|2|1|2|1")


def rollback(db, api, kind):
    _, piece = receive(api)
    data = payload(piece)
    start(api)
    sale = sales(api, status=201, data=data) if kind == "refund_cash" else None
    db.sql(f"""
        CREATE FUNCTION cash.reject_commerce_test() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NOT EXISTS (
                SELECT FROM inventory.stock_movement s WHERE s.sale_id::text = NEW.operation_reference
                AND s.kind = '{'returned' if sale else 'sold'}'
            ) THEN
                RAISE EXCEPTION 'stock movement must be staged first';
            END IF;
            PERFORM nextval('cash.test_staged');
            RAISE EXCEPTION 'synthetic cash write failure';
        END;
        $$;
        CREATE SEQUENCE cash.test_staged;
        CREATE TRIGGER reject_commerce_test BEFORE INSERT ON cash.movement FOR EACH ROW
        WHEN (NEW.kind = '{kind}') EXECUTE FUNCTION cash.reject_commerce_test();
        ALTER FUNCTION cash.reject_commerce_test() SECURITY DEFINER SET search_path TO pg_catalog;
        """, role=MIGRATION_ROLE)
    if sale:
        refund(api, sale, 503)
    else:
        sales(api, status=503, data=data)
    equal("Kasa yazımı sırasında stok hareketi aynı işlemde hazırlanmıştı", "t",
          db.sql("SELECT is_called FROM cash.test_staged"))
    counts(db, "0|1|1|0|1|1|0|1|0" if sale else "1|0|0|0|1|0|0|0|0")
    db.sql("DROP TRIGGER reject_commerce_test ON cash.movement", role=MIGRATION_ROLE)
    if sale:
        refund(api, sale)
        counts(db, "1|1|1|1|1|1|1|1|1")
    else:
        sales(api, status=201, data=data)
        counts(db, "0|1|1|0|1|1|0|1|0")


def queued(db, first, second):
    lock = "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND classid=4294967295 AND objid=4294967295 AND "
    with subprocess.Popen(db.psql(), cwd=ROOT, env=db.env, text=True, stdin=subprocess.PIPE,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as holder, ThreadPoolExecutor(max_workers=2) as pool:
        try:
            holder.stdin.write("BEGIN; SELECT pg_advisory_xact_lock(-1);\n")
            holder.stdin.flush()
            wait_for(lambda: db.sql(lock + "granted") == "1", "kasa kilidi tutuldu")
            one = pool.submit(first)
            wait_for(lambda: db.sql(lock + "NOT granted") == "1", "ilk istek kilitte")
            two = pool.submit(second)
            wait_for(lambda: db.sql(lock + "NOT granted") == "2", "ikinci istek kilitte")
            equal("Aynı şube kasa kilidinde gerçek bekleyen istekler", "2", db.sql(lock + "NOT granted"))
            holder.communicate("COMMIT;\n", timeout=5)
            return one.result(), two.result()
        finally:
            if holder.poll() is None:
                holder.kill()
                holder.wait()


def parallel(db, api, mode):
    _, piece = receive(api)
    data = payload(piece)
    day = start(api)
    sell = lambda: sales(api, status=None, data=data)
    if mode == "two-terminals":
        first, second = queued(db, sell, lambda: sales(api, status=None, data=payload(piece), subject=MANAGER))
        equal("Son parça, iki terminal", [201, 409, "piece_unavailable"], [first[0], second[0], second[1]["status"]])
    elif mode == "same-key":
        first, second = queued(db, sell, sell)
        equal("Eşzamanlı aynı anahtar", [201, 200, True], [first[0], second[0], first[1] == second[1]])
    elif mode == "sale-first":
        first, second = queued(db, sell, lambda: close(api, day, "3250.00", None))
        equal("Satış önce: kapanış tahsilatı içerir", [201, 200, "3250.00"],
              [first[0], second[0], second[1]["expectedCash"]])
    else:
        first, second = queued(db, lambda: close(api, day, "2000.00", None), sell)
        equal("Kapanış önce: satış geri alındı", [200, 409, "cash_closed"], [first[0], second[0], second[1]["status"]])

    counts(db, "1|0|0|0|1|0|0|0|0" if mode == "close-first" else "0|1|1|0|1|1|0|1|0")


CASES = {
    "S06-MIGRATION[empty]": "Boş DB’de 001–005, satış tablolarında RLS ve boş işlem sayaçları.",
    "S06-MIGRATION[existing]": "05 verileri, stok kartı, izinler, fiyat ve kapanış korunur.",
    "S06-DEMO": "2000.00 → 3250.00 → 2000.00, stok 1 → 0 → 1, tekrar ve çift iade kontrolleri.",
    "S06-AUTH": "Oturumsuz 401, yetkisiz 403, şube dışı 404 ve RLS izolasyonu.",
    "S06-DAY[23:59:59→00:00]": "Önceki satış bugünün kasasına özgün tutarla iade edilir.",
    "S06-PRICE": "Güncel kasa yoksa yazım yok. Fiyat değişiminde yeniden onay; aynı parça iadeden sonra satılabilir.",
    "S06-ROLLBACK[sale_cash]": "Kasa tahsilat hatası stok çıkışını, satış satırını ve satışı geri alır.",
    "S06-ROLLBACK[refund_cash]": "Nakit iade hatası stok geri girişini ve iadeyi geri alır.",
    "S06-RACE[two-terminals]": "İki terminalin son parça isteğinden bir stok çıkışı, satış ve tahsilat.",
    "S06-RACE[same-key]": "Eşzamanlı aynı anahtar aynı cevabı ve tek satış oluşturur.",
    "S06-RACE[sale-first]": "Satış önce yazılırsa 3250.00 kapanışa dahil edilir.",
    "S06-RACE[close-first]": "Kapanış önce olursa satış 409, stok ve hareket sayaçları değişmez.",
}


def run_case(case):
    with tempfile.TemporaryDirectory(prefix="bkp-sales-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            if case == "S06-MIGRATION[existing]":
                existing(db)
                return
            db.migrate()
            if case == "S06-MIGRATION[empty]":
                verify_layout(db, "0|0|0|0|0|0|0|0|0")
                return
            fixtures(db)
            db.env["ConnectionStrings__Pricing"] = db.env["ConnectionStrings__Pricing"].replace(
                "Maximum Pool Size=1", "Maximum Pool Size=4")
            clockfile = db.directory / "sale-clock"
            if case.startswith("S06-DAY"):
                clockfile.write_text("2026-12-03T20:59:59Z")
                db.env["CashFixture__ClockFile"] = str(clockfile)
            with db.api(fixture=True) as (api, _):
                if case.startswith("S06-DAY"):
                    day_change(db, api, clockfile)
                elif case.startswith("S06-RACE"):
                    parallel(db, api, case.partition("[")[2][:-1])
                elif case.startswith("S06-ROLLBACK"):
                    rollback(db, api, case.partition("[")[2][:-1])
                else:
                    {"S06-DEMO": demo, "S06-AUTH": auth, "S06-PRICE": price_change}[case](db, api)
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
