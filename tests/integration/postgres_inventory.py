"""Verify inventory migrations, branch permissions and durable stock transactions."""

import argparse
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from postgres_pricing import APP_ROLE, MIGRATION_ROLE, Blocked, Cluster, equal, http

BASE = "/api/v1/admin/branches"
MIGRATION = "db/migrations/003_inventory.sql"
PRODUCT = {"sku": "DEMO-GMS-01", "name": "Gümüş kolye ucu", "category": "Kolye ucu", "fineness": 925,
           "salePriceTry": "1250.00"}
BAD_WEIGHTS = {
    "I04-WEIGHT[0]": ("0", "0"),
    "I04-WEIGHT[-1]": ("-1", "1"),
    "I04-WEIGHT[2.5001]": ("2.5001", "2.500"),
    "I04-WEIGHT[metal-over]": ("2.500", "2.501"),
}


def endpoint(branch, path=""):
    return f"{BASE}/{branch}/inventory{path}"


def call(api, path="", status=200, *, subject="fixture-a", branch=1, data=None):
    headers = {"X-Test-Subject": subject} if subject else None
    return http(api, endpoint(branch, path), status, method="GET" if data is None else "POST", body=data, headers=headers)


def product(api, branch=1, subject="fixture-a", **overrides):
    return call(api, "/products", 201, branch=branch, subject=subject, data=PRODUCT | overrides)


def receipt(item, *, physical="2.500", metal="2.500"):
    return {"productId": item["id"], "requestId": str(uuid4()), "physicalGrams": physical, "metalGrams": metal}


def totals(db):
    return db.sql("""
        SELECT (SELECT count(*) FROM inventory.product),
               (SELECT count(*) FROM inventory.piece),
               (SELECT count(*) FROM inventory.stock_movement)
        """, role=MIGRATION_ROLE)


def fixtures(db):
    db.seed_branches()
    db.file("tests/integration/branch_memberships.sql", MIGRATION_ROLE)
    db.sql("""
        UPDATE pricing.branch_membership SET can_write_catalog=true, can_receive_stock=true
        WHERE subject IN ('fixture-a', 'fixture-b')
        """, role=MIGRATION_ROLE)


def verify_layout(db):
    equal("Üç RLS etkin envanter tablosu", "piece,product,stock_movement", db.sql("""
        SELECT string_agg(relname, ',' ORDER BY relname) FROM pg_class
        WHERE relnamespace = 'inventory'::regnamespace AND relkind = 'r' AND relrowsecurity
        """))
    equal("Boş envanter", "0|0|0", totals(db))


def seed_legacy_stock(db):
    db.sql("""
        INSERT INTO inventory.product (branch_id, id, sku, name, category, fineness, sale_price_try)
        VALUES (1, '04000000-0000-4000-8000-000000000001', 'DEMO-GMS-01', 'Gümüş kolye ucu', 'Kolye ucu', 925, 1250);
        WITH piece AS (
            INSERT INTO inventory.piece (branch_id, product_id, request_id, fineness, physical_grams, metal_grams)
            VALUES (1, '04000000-0000-4000-8000-000000000001', gen_random_uuid(), 925, 2.5, 2.5)
            RETURNING id
        )
        INSERT INTO inventory.stock_movement (branch_id, piece_id, kind, actor_subject)
        SELECT 1, id, 'received', 'fixture-a' FROM piece;
        """, role=MIGRATION_ROLE)


def migrate_existing(db):
    db.file("db/migrations/001_pricing.sql", MIGRATION_ROLE)
    db.file("db/migrations/002_branch_authorization.sql", MIGRATION_ROLE)
    db.seed_branches()
    db.file("tests/integration/branch_memberships.sql", MIGRATION_ROLE)
    db.seed_rate()
    before = db.persisted_rows()
    db.file(MIGRATION, MIGRATION_ROLE)
    equal("Fiyat verileri korundu", True, before == db.persisted_rows())
    equal("Eski üyeler yeni yazma yetkisi almadı", "0", db.sql("""
        SELECT count(*) FROM pricing.branch_membership WHERE can_write_catalog OR can_receive_stock
        """))
    verify_layout(db)
    for migration in ("004_cash_register.sql", "005_sales.sql", "006_accounts.sql", "012_purchase_documents_and_sale_baskets.sql"):
        db.file("db/migrations/" + migration, MIGRATION_ROLE)
    with db.api(fixture=True) as (api, _):
        equal("Eski üyelik fiyat yetkisi", {"ruleVersion": 1, "spread": 0.01},
              http(api, f"{BASE}/1/price-rule", 200, headers={"X-Test-Subject": "fixture-a"}))
        equal("Eski üyelik stok okuması", {"canWriteCatalog": False, "canReceiveStock": False}, call(api)["permissions"])


def completed_receipt(db, api):
    item = product(api)
    equal("Kart alanları", PRODUCT, {key: item[key] for key in PRODUCT})
    equal("Ürün kartı sonrası parça", [], call(api)["pieces"])
    equal("Kart sonrası PostgreSQL sayaçları", "1|0|0", totals(db))
    request = receipt(item)
    piece = call(api, "/pieces", 201, data=request)
    equal("Parça, bağımsız ağırlıklar ve dört ondalık gösterim", {
        "productId": item["id"], "barcode": "BK-D000001", "fineness": 925,
        "physicalGrams": "2.500", "metalGrams": "2.500", "fineGrams": "2.3125",
        "available": True,
    }, piece)
    equal("PostgreSQL altı ondalık has gram ve bir giriş hareketi",
          "2.312500|received|fixture-a", db.sql("""
        SELECT p.fine_grams::text, m.kind, m.actor_subject FROM inventory.piece p
        JOIN inventory.stock_movement m ON (m.branch_id, m.piece_id) = (p.branch_id, p.id)
        """, role=MIGRATION_ROLE))
    equal("Parça ve hareket sayısı", "1|1|1", totals(db))
    for path in ("/pieces/BK-D000001", "/pieces/BK-D000001/label", "/pieces/BK-D000001/label"):
        equal("Aynı parça ve barkod, ürün adı ve fiyat",
              piece | {"productName": item["name"], "salePriceTry": item["salePriceTry"]}, call(api, path))
    equal("Yeniden baskı sonrasında sayaçlar", "1|1|1", totals(db))

    second = call(api, "/pieces", 201, data=receipt(item, physical="2.500", metal="1.001"))
    equal("Metal ağırlığından altı ondalık hassasiyet", ["BK-D000002", "2.500", "1.001", "0.925925"],
          [second["barcode"], second["physicalGrams"], second["metalGrams"], second["fineGrams"]])


def duplicate(db, api):
    product(api)
    equal("Şubede büyük/küçük harf farkıyla yinelenen SKU", {"status": "duplicate_sku"},
          call(api, "/products", 409, data=PRODUCT | {"sku": "demo-gms-01"}))
    product(api, branch=2, subject="fixture-b")
    equal("İki şubede birer ürün ve stok yok", "2|0|0", totals(db))


def weight(db, api, physical, metal):
    item = product(api)
    equal("Geçersiz giriş", {"status": "invalid_receipt"},
          call(api, "/pieces", 400, data=receipt(item, physical=physical, metal=metal)))
    equal("Parça ve hareket yaratılmadı", "1|0|0", totals(db))


def authorization(db, api):
    item = product(api)
    call(api, "/pieces", 201, data=receipt(item))
    call(api, status=401, subject=None)
    call(api, "/products", 401, subject=None, data=PRODUCT)
    call(api, status=404, branch=2)
    call(api, "/products", 404, branch=2, data=PRODUCT)
    call(api, "/pieces", 404, subject="fixture-b", branch=2, data=receipt(item))
    call(api, "/pieces/BK-D000001", 404, subject="fixture-b", branch=2)
    call(api, "/pieces/BK-D000001/label", 404, subject="fixture-b", branch=2)
    viewer = "fixture-a-viewer"
    equal("Salt okuma izinleri", {"canWriteCatalog": False, "canReceiveStock": False}, call(api, subject=viewer)["permissions"])
    call(api, "/pieces/BK-D000001", subject=viewer)
    call(api, "/pieces/BK-D000001/label", 403, subject=viewer)
    call(api, "/products", 403, subject=viewer, data=PRODUCT)
    call(api, "/pieces", 403, subject=viewer, data=receipt(item))
    db.sql("""
        INSERT INTO pricing.branch_membership
            (subject, branch_id, can_write_catalog, can_receive_stock) VALUES ('fixture-a', 2, true, false)
        """, role=MIGRATION_ROLE)
    card_only = product(api, branch=2)
    call(api, "/pieces", 403, branch=2, data=receipt(card_only))
    equal("RLS bağlamı olmayan okumalar", "0|0", db.sql("""
        SELECT (SELECT count(*) FROM inventory.product), (SELECT count(*) FROM inventory.piece)
        """, role=APP_ROLE))
    denied = db.sql("""
        BEGIN;
        SET LOCAL pricing.branch_id = '1';
        SET LOCAL pricing.auth_subject = 'fixture-a-viewer';
        INSERT INTO inventory.product VALUES (1, gen_random_uuid(), 'DENIED', 'Denied', 'test', 925, 1);
        ROLLBACK;
        """, role=APP_ROLE, check=False)
    equal("Doğrudan RLS salt okuma yazımı 42501", True, denied.returncode != 0 and "42501" in denied.stderr)
    equal("Reddedilen isteklerden sonra iki kart, bir parça ve bir hareket", "2|1|1", totals(db))


def rollback(db, api):
    item = product(api)
    request = receipt(item)
    db.sql("""
        CREATE FUNCTION inventory.reject_test_movement() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'synthetic movement failure';
        END;
        $$;
        CREATE TRIGGER reject_test_movement BEFORE INSERT ON inventory.stock_movement
        FOR EACH ROW EXECUTE FUNCTION inventory.reject_test_movement();
        """, role=MIGRATION_ROLE)
    call(api, "/pieces", 503, data=request)
    equal("Hareket hatasında parça ve hareket geri alındı", "1|0|0", totals(db))
    equal("Parça artık görünmüyor", [], call(api)["pieces"])
    db.sql("DROP TRIGGER reject_test_movement ON inventory.stock_movement", role=MIGRATION_ROLE)
    call(api, "/pieces", 201, data=request)
    equal("Aynı istek güvenle yeniden denendi", "1|1|1", totals(db))


def replay(db, api):
    item = product(api)
    request = receipt(item)
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(lambda _: call(api, "/pieces", None, data=request), range(2)))
    equal("Aynı isteğin eşzamanlı HTTP sonuçları", [200, 201], sorted(status for status, _ in replies))
    equal("Aynı barkod", replies[0][1], replies[1][1])
    equal("Aynı istek kimliğiyle farklı gramaj", {"status": "receipt_conflict"},
          call(api, "/pieces", 409, data=request | {"physicalGrams": "3.000"}))
    equal("Tek parça ve tek hareket", "1|1|1", totals(db))


CASES = {
    "I04-MIGRATION[empty]": "Boş veritabanında 001–003 ve üç RLS etkin tablo.",
    "I04-MIGRATION[existing]": "001–002 uygulanmış ve fiyatı olan DB, 003 ile veri veya izin kaybetmeden yükselir.",
    "I04-RECEIPT": "Kartta sıfır stok, teslimde parça ve hareket, 2.312500 has gram ve yeniden etiket.",
    "I04-DUPLICATE": "Yinelenen SKU aynı şubede 409, diğer şubede kullanılabilir.",
    "I04-AUTH": "Oturum, şube üyeliği, bağımsız işlem izinleri ve PostgreSQL RLS.",
    "I04-ROLLBACK": "Hareket yazımı hatasında parça geri alınır, aynı istek yeniden denenebilir.",
    "I04-RETRY[parallel]": "Eşzamanlı aynı giriş tek parça ve tek hareket yazar.",
    **{case: f"Geçersiz fiziksel/metal gram {weights} HTTP 400 ve yazım yok." for case, weights in BAD_WEIGHTS.items()},
}


def run_case(case):
    with tempfile.TemporaryDirectory(prefix="bkp-inventory-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            if case == "I04-MIGRATION[existing]":
                migrate_existing(db)
                return
            db.migrate()
            if case == "I04-MIGRATION[empty]":
                verify_layout(db)
                return
            fixtures(db)
            db.env["ConnectionStrings__Pricing"] = db.env["ConnectionStrings__Pricing"].replace(
                "Maximum Pool Size=1", "Maximum Pool Size=4")
            with db.api(fixture=True) as (api, _):
                if case in BAD_WEIGHTS:
                    weight(db, api, *BAD_WEIGHTS[case])
                else:
                    {"I04-RECEIPT": completed_receipt, "I04-DUPLICATE": duplicate, "I04-AUTH": authorization,
                     "I04-ROLLBACK": rollback, "I04-RETRY[parallel]": replay}[case](db, api)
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
