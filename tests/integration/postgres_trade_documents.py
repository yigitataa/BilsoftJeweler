"""Verify document and basket transactions against disposable PostgreSQL."""

import argparse
import subprocess
import sys
import tempfile
from uuid import uuid4

from postgres_accounts import fixtures, inventory, party, product, settle, statement
from postgres_cash import call as cash, start
from postgres_pricing import APP_ROLE, MIGRATION_ROLE, Blocked, Cluster, equal, http
from postgres_sales import MANAGER, queued, refund, sales


MIGRATION = "db/migrations/012_purchase_documents_and_sale_baskets.sql"
CASES = {
    "T12-MIGRATION[empty]": "Boş PostgreSQL, 012 şeması ve stok/alış tablolarının RLS kuralları.",
    "T12-MIGRATION[existing]": "Eski tek satırlı satış ve alış okunur ve modern uçlardan iade edilir.",
    "T12-PURCHASE[4]": "Taslak düzenleme, onay, dört benzersiz barkod, vadeli alım ve eşzamanlı çift teslim.",
    "T12-PURCHASE[cash]": "Farklı kartlar ve kısmi nakit için tek kasa ve tek borç hareketi.",
    "T12-PURCHASE[cancel]": "Teslimden önce iptal edilir. İptalden sonra teslim, stok ve cari yazımı yok.",
    "T12-PURCHASE[return]": "Stoktaki parça kaynak satırına bağlı iade edilir. Satılmış parça reddedilir.",
    "T12-SALE[basket]": "Çift barkod ve değişen fiyat reddedilir. Tek satış/ödeme, iki stok çıkışı ve tam iade doğrulanır.",
    "T12-SALE[credit]": "İki satır, kısmi TL tahsilatı ve cari alacağın tam iadesi.",
    "T12-SALE[race]": "Kesişen iki sepet tek kasa kilidinde sıralanır ve yalnız biri kalıcı olur.",
    "T12-AUTH": "Başka şubenin alış belgesi ve barkodu okunamaz veya satılamaz.",
    **{f"T12-ROLLBACK[{phase}]": f"{phase} ikinci satırında PostgreSQL hatası bütün ticari yazımları geri alır."
       for phase in ("purchase", "sale", "refund")},
}


def docs(api, path="", *, status=200, data=None, branch=1, subject=MANAGER):
    return http(api, f"/api/v1/admin/branches/{branch}/accounts/purchase-documents{path}", status,
                method="GET" if data is None else "POST", body=data,
                headers={"X-Test-Subject": subject} if subject else None)


def action(api, doc, verb, status=201):
    return docs(api, f"/{doc['id']}/{verb}", status=status, data={"revision": doc["revision"]})


def draft_data(card, supplier, cash_amount="0", other_card=None):
    rows = [{"productId": (other_card or card)["id"] if index == 3 else card["id"],
             "physicalGrams": value, "metalGrams": value, "cost": "800.00"}
            for index, value in enumerate(("2.100", "2.300", "2.500", "2.700"))]
    return {"id": str(uuid4()), "revision": 0, "supplierId": supplier["id"], "cashAmount": cash_amount, "lines": rows}


def prepare(api, cash_amount="0", different_cards=False, receive=True):
    day = start(api)
    card = product(api)
    supplier = party(api, "supplier")
    other_card = product(api, sku="DEMO-SILVER-02", name="Gümüş yüzük") if different_cards else None
    data = draft_data(card, supplier, cash_amount, other_card)
    draft = docs(api, status=201, data=data)
    approved = action(api, draft, "approve")
    return (action(api, approved, "receive") if receive else approved), day, supplier


def basket(lines, **options):
    return {"requestId": str(uuid4()), "lines": [{"barcode": line["barcode"], "expectedAmount": "1250.00"}
                                                for line in lines], **options}


def balances(api, supplier, expected):
    equal("Satılabilir stok, kasa ve tedarikçi TL", expected,
          [sum(piece["available"] for piece in inventory(api)["pieces"]),
           cash(api)["day"]["expectedCash"], statement(api, supplier)["balanceTry"]])


def financial_rows(db):
    return db.sql("""
        SELECT (SELECT count(*) FROM accounts.purchase),
               (SELECT count(*) FROM inventory.piece),
               (SELECT count(*) FROM inventory.stock_movement),
               (SELECT count(*) FROM sales.sale),
               (SELECT count(*) FROM sales.sale_line),
               (SELECT count(*) FROM sales.refund),
               (SELECT count(*) FROM cash.movement),
               (SELECT count(*) FROM accounts.entry)
        """, role=MIGRATION_ROLE)


def empty_schema(db):
    equal("012 tabloları ve RLS", "purchase_document|t,purchase_document_line|t,purchase_return|t", db.sql("""
        SELECT string_agg(relname || '|' || relrowsecurity::text, ',' ORDER BY relname)
        FROM pg_class WHERE relnamespace = 'accounts'::regnamespace AND relname IN
            ('purchase_document','purchase_document_line','purchase_return')
        """).replace("true", "t"))
    equal("Temiz sayaçlar", "0|0|0|0|0|0|0|0", financial_rows(db))


def old_records(db, api):
    card = product(api)
    supplier = party(api, "supplier")
    day = start(api)
    sale_id, purchase_id = uuid4(), uuid4()
    db.sql(f"""
        INSERT INTO inventory.piece (branch_id, product_id, request_id, fineness, physical_grams, metal_grams)
        VALUES (1, '{card['id']}', gen_random_uuid(), 925, 2.100, 2.100),
               (1, '{card['id']}', gen_random_uuid(), 925, 2.300, 2.300);
        INSERT INTO inventory.stock_movement (branch_id, piece_id, kind, actor_subject)
        SELECT branch_id, id, 'received', '{MANAGER}' FROM inventory.piece;
        INSERT INTO accounts.purchase (branch_id, id, request_id, supplier_id, piece_id, cost, cash_amount, actor_subject, occurred_at)
        VALUES (1, '{purchase_id}', gen_random_uuid(), '{supplier['id']}', 1, 800, 0, '{MANAGER}', now());
        INSERT INTO accounts.entry (branch_id, id, party_id, kind, unit, amount, is_debit, purchase_id, actor_subject, occurred_at)
        VALUES (1, '{purchase_id}', '{supplier['id']}', 'purchase', 'TRY', 800, true, '{purchase_id}', '{MANAGER}', now());
        BEGIN;
        INSERT INTO sales.sale (branch_id, id, request_id, actor_subject, cash_amount, cash_movement_id, day_id, occurred_at)
        VALUES (1, '{sale_id}', gen_random_uuid(), '{MANAGER}', 1250, '{sale_id}', '{day['id']}', now());
        INSERT INTO sales.sale_line VALUES (1, '{sale_id}', 2, 'Sentetik 09B', 1250);
        UPDATE inventory.piece SET active_sale_id = '{sale_id}' WHERE id = 2;
        INSERT INTO inventory.stock_movement (branch_id, piece_id, sale_id, actor_subject, kind)
        VALUES (1, 2, '{sale_id}', '{MANAGER}', 'sold');
        INSERT INTO cash.movement (branch_id, day_id, id, kind, amount, reason, operation_reference, actor_subject, occurred_at)
        VALUES (1, '{day['id']}', '{sale_id}', 'sale_cash', 1250, 'Sentetik 09B', '{sale_id}', '{MANAGER}', now());
        COMMIT;
        """, role=MIGRATION_ROLE)
    db.file(MIGRATION, MIGRATION_ROLE)
    db.file("db/migrations/013_commerce_payments.sql", MIGRATION_ROLE)
    saved = docs(api, f"/{purchase_id}")
    equal("Eski alış kimliği, barkod ve borç", [str(purchase_id), "BK-D000001", "800.00"],
          [saved["id"], saved["lines"][0]["barcode"], statement(api, supplier)["balanceTry"]])
    old_sale = sales(api, f"/{sale_id}", subject=MANAGER)["sale"]
    equal("Eski satış kimliği, barkod ve tutar", [str(sale_id), "BK-D000002", "1250.00"],
          [old_sale["id"], old_sale["lines"][0]["barcode"], old_sale["amount"]])
    refund(api, old_sale)
    docs(api, f"/{purchase_id}/lines/{saved['lines'][0]['id']}/return", status=201, data={})
    balances(api, supplier, [1, "2000.00", "0.00"])


def purchase_parallel(db, api):
    start(api)
    card = product(api)
    supplier = party(api, "supplier")
    data = draft_data(card, supplier)
    first = docs(api, status=201, data={**data, "lines": data["lines"][:2]})
    edited = docs(api, status=201, data={**data, "revision": first["revision"]})
    equal("Taslak revizyonu ve satır sayısı", [2, 4], [edited["revision"], len(edited["lines"])])
    balances(api, supplier, [0, "2000.00", "0.00"])
    approved = action(api, edited, "approve")
    balances(api, supplier, [0, "2000.00", "0.00"])
    def receive():
        return action(api, approved, "receive", status=None)
    first_response, second_response = queued(db, receive, receive)
    equal("İlk teslim ve idempotent tekrar", [201, 200], [first_response[0], second_response[0]])
    equal("İki yanıt aynı belge", first_response[1], second_response[1])
    equal("Benzersiz barkodlar", 4, len({line["barcode"] for line in first_response[1]["lines"]}))
    balances(api, supplier, [4, "2000.00", "3200.00"])
    equal("Tek alış ve borç", "1|4|4|0|0|0|0|1", financial_rows(db))


def cash_purchase(db, api):
    doc, _, supplier = prepare(api, "300.00", different_cards=True)
    equal("Belgede iki ayrı ürün kartı", 2, len({line["productId"] for line in doc["lines"]}))
    balances(api, supplier, [4, "1700.00", "2900.00"])
    equal("Tek peşin hareket ve tek borç", "1|4|4|0|0|0|1|1", financial_rows(db))


def cancel_purchase(db, api):
    doc, _, supplier = prepare(api, receive=False)
    equal("İptal edildi", "cancelled", action(api, doc, "cancel")["status"])
    equal("İptal edilen teslim edilemez", "document_conflict", action(api, doc, "receive", 409)["status"])
    balances(api, supplier, [0, "2000.00", "0.00"])
    equal("Ticari kayıt yok", "0|0|0|0|0|0|0|0", financial_rows(db))


def supplier_return(db, api):
    doc, _, supplier = prepare(api)
    lines = doc["lines"]
    sold = sales(api, status=201, data=basket(lines[:1]))
    location = f"/{doc['id']}/lines"
    equal("Satılmış parçaya tedarikçi iadesi reddi", "piece_unavailable",
          docs(api, f"{location}/{lines[0]['id']}/return", status=409, data={})["status"])
    target = f"{location}/{lines[1]['id']}/return"
    returned = docs(api, target, status=201, data={})
    equal("İkinci iade aynı sonuç", returned, docs(api, target, data={}))
    balances(api, supplier, [2, "3250.00", "2400.00"])
    equal("İade stok hareketi, kaynak satır ve cari bağlantısı", "1", db.sql(f"""
        SELECT count(*) FROM accounts.purchase_return r
        JOIN inventory.stock_movement m ON (m.branch_id,m.purchase_return_id,m.piece_id) = (r.branch_id,r.id,r.piece_id)
        JOIN accounts.entry e ON (e.branch_id,e.purchase_return_id,e.purchase_id) = (r.branch_id,r.id,r.purchase_id)
        WHERE r.line_id = '{lines[1]['id']}' AND e.amount = 800 AND NOT e.is_debit
        """, role=MIGRATION_ROLE))
    equal("Tedarikçiye iade edilen barkod satılamaz", "piece_unavailable",
          sales(api, status=409, data=basket(lines[1:2]))["status"])
    refund(api, sold)
    balances(api, supplier, [3, "2000.00", "2400.00"])


def checkout(db, api):
    doc, _, supplier = prepare(api)
    lines = doc["lines"]
    duplicate = basket([lines[0], {**lines[0], "barcode": lines[0]["barcode"].lower()}])
    equal("Aynı barkod 400", "duplicate_barcode", sales(api, status=400, data=duplicate)["status"])
    wrong = basket(lines[:2])
    wrong["lines"][1]["expectedAmount"] = "1200.00"
    equal("İkinci satırda değişen fiyat 409", "price_changed", sales(api, status=409, data=wrong)["status"])
    equal("İki ret sonrası satış yok", "1|4|4|0|0|0|0|1", financial_rows(db))
    original = basket(lines[:2])
    saved = sales(api, status=201, data=original)
    equal("İstek sırası değişse de aynı satış", saved,
          sales(api, data={**original, "lines": list(reversed(original["lines"]))}))
    equal("Aynı anahtarla değişen sepet", "sale_conflict",
          sales(api, status=409, data={**original, "lines": basket(lines[2:])["lines"]})["status"])
    equal("Tek satış ve tahsilat, iki satır", "1|4|6|1|2|0|1|1", financial_rows(db))
    balances(api, supplier, [2, "4500.00", "3200.00"])
    details = sales(api, f"/{saved['id']}", subject=MANAGER)
    equal("Satış toplamı, nakit ve iki satır", ["2500.00", "2500.00", 2],
          [details["sale"]["amount"], details["sale"]["cashAmount"], len(details["sale"]["lines"])])
    equal("Tek nakit iade", "2500.00", refund(api, saved)["amount"])
    equal("Çift iade reddi", "already_refunded", refund(api, saved, status=409)["status"])
    equal("İki stok dönüşü, bir nakit iadesi", "1|4|8|1|2|1|2|1", financial_rows(db))
    balances(api, supplier, [4, "2000.00", "3200.00"])


def credit(db, api):
    doc, _, supplier = prepare(api)
    customer = party(api, "customer")
    saved = sales(api, status=201, data=basket(doc["lines"][:2], customerId=customer["id"], cashAmount="500.00"))
    equal("2.000 TL borç", "2000.00", statement(api, customer)["balanceTry"])
    settle(api, saved, "collections", {"requestId": str(uuid4()), "amount": "250.00"})
    equal("750 TL fiilî iade", "750.00", refund(api, saved)["amount"])
    equal("Cari ters kayıt", "0.00", statement(api, customer)["balanceTry"])
    balances(api, supplier, [4, "2000.00", "3200.00"])


def concurrent_baskets(db, api):
    doc, _, supplier = prepare(api)
    lines = doc["lines"]
    first, second = queued(db, lambda: sales(api, status=None, data=basket(lines[:2])),
                          lambda: sales(api, status=None, data=basket(lines[1:3])))
    equal("Kesişen sepetler", [201, 409, "piece_unavailable"], [first[0], second[0], second[1]["status"]])
    equal("Bir başlık, iki satır, tek kasa tahsilatı", "1|4|6|1|2|0|1|1", financial_rows(db))
    balances(api, supplier, [2, "4500.00", "3200.00"])


def isolation(db, api):
    doc, _, _ = prepare(api)
    docs(api, f"/{doc['id']}", status=401, subject=None)
    docs(api, f"/{doc['id']}", status=404, branch=2, subject="fixture-b")
    docs(api, f"/{doc['id']}/receive", status=404, data={"revision": doc["revision"]}, branch=2, subject="fixture-b")
    sales(api, status=404, branch=2, subject="fixture-b", data=basket(doc["lines"][:2]))
    equal("Yabancı şubede RLS belge, satır ve iade", "0|0|0", db.sql("""
        SET pricing.auth_subject = 'fixture-b'; SET pricing.branch_id = '2';
        SELECT (SELECT count(*) FROM accounts.purchase_document), (SELECT count(*) FROM accounts.purchase_document_line),
               (SELECT count(*) FROM accounts.purchase_return)
        """, role=APP_ROLE))


def rollback(db, api, phase):
    doc, _, supplier = prepare(api, receive=phase != "purchase")
    data = basket(doc["lines"][:2]) if phase != "purchase" else None
    sold = sales(api, status=201, data=data) if phase == "refund" else None
    table, condition = {
        "purchase": ("inventory.stock_movement", "NEW.kind = 'received' AND (SELECT count(*) FROM inventory.stock_movement) = 1"),
        "sale": ("sales.sale_line", "(SELECT count(*) FROM sales.sale_line WHERE sale_id = NEW.sale_id) = 1"),
        "refund": ("inventory.stock_movement", "NEW.kind = 'returned' AND (SELECT count(*) FROM inventory.stock_movement WHERE kind = 'returned') = 1"),
    }[phase]
    db.sql(f"""
        CREATE FUNCTION public.fail_second_row() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        BEGIN
            IF {condition} THEN RAISE EXCEPTION 'Sentetik ikinci satır' USING ERRCODE = '23514'; END IF;
            RETURN NEW;
        END;
        $$;
        CREATE TRIGGER fail_second_row BEFORE INSERT ON {table} FOR EACH ROW EXECUTE FUNCTION public.fail_second_row();
        """, role=MIGRATION_ROLE)
    before = financial_rows(db)
    attempt = {
        "purchase": lambda status: action(api, doc, "receive", status),
        "sale": lambda status: sales(api, status=status, data=data),
        "refund": lambda status: refund(api, sold, status=status),
    }[phase]
    attempt(503)
    equal("İkinci satır hatasından sonra sayaçlar aynı", before, financial_rows(db))
    balances(api, supplier, {
        "purchase": [0, "2000.00", "0.00"],
        "sale": [4, "2000.00", "3200.00"],
        "refund": [2, "4500.00", "3200.00"],
    }[phase])
    db.sql(f"DROP TRIGGER fail_second_row ON {table}", role=MIGRATION_ROLE)
    attempt(201)
    if phase == "refund":
        balances(api, supplier, [4, "2000.00", "3200.00"])


def run(case):
    with tempfile.TemporaryDirectory(prefix="bkp-09c-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            db.migrate(purchase_documents=case != "T12-MIGRATION[existing]")
            if case == "T12-MIGRATION[empty]":
                return empty_schema(db)
            fixtures(db)
            db.env["ConnectionStrings__Pricing"] = db.env["ConnectionStrings__Pricing"].replace("Pool Size=1", "Pool Size=4")
            with db.api(fixture=True) as (api, _):
                if case.startswith("T12-ROLLBACK"):
                    rollback(db, api, case.split("[")[1][:-1])
                else:
                    cases = {"T12-MIGRATION[existing]": old_records, "T12-PURCHASE[4]": purchase_parallel,
                             "T12-PURCHASE[cash]": cash_purchase, "T12-PURCHASE[cancel]": cancel_purchase,
                             "T12-PURCHASE[return]": supplier_return, "T12-SALE[basket]": checkout,
                             "T12-SALE[credit]": credit, "T12-SALE[race]": concurrent_baskets, "T12-AUTH": isolation}
                    cases[case](db, api)
        finally:
            db.control("stop", check=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    case = parser.parse_args().case
    print(f"{case} | Beklenen: {CASES[case]}", flush=True)
    try:
        run(case)
    except (Blocked, FileNotFoundError, PermissionError) as error:
        print(f"{case} | Bloke: {error}", file=sys.stderr)
        sys.exit(77)
    except (AssertionError, OSError, subprocess.SubprocessError) as error:
        print(f"{case} | Kaldı: {error}", file=sys.stderr)
        if isinstance(error, subprocess.CalledProcessError) and error.stderr:
            print(error.stderr, file=sys.stderr)
        sys.exit(1)
    print(f"{case} | Geçti")
