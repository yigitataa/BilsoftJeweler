"""Verify branch accounts, commercial settlements and refunds against PostgreSQL."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import sys
import tempfile
from threading import Barrier
from uuid import uuid4

from postgres_cash import call as cash, close, move, movement, start
from postgres_inventory import call as inventory, product, receipt, seed_legacy_stock
from postgres_pricing import APP_ROLE, Blocked, Cluster, MIGRATION_ROLE, equal, http
from postgres_sales import CASHIER, MANAGER, VIEWER, fixtures as sale_fixtures, payload, refund, sales

MIGRATION = "db/migrations/006_accounts.sql"


def accounts(api, path="", status=200, *, branch=1, subject=MANAGER, data=None):
    return http(api, f"/api/v1/admin/branches/{branch}/accounts{path}", status,
                method="GET" if data is None else "POST", body=data,
                headers={"X-Test-Subject": subject} if subject else None)


def new_request(**fields):
    return {"requestId": str(uuid4()), **fields}


def party(api, kind):
    return accounts(api, "/parties", 201, data=new_request(kind=kind, name=f"Sentetik {kind}"))


def statement(api, card):
    return accounts(api, f"/parties/{card['id']}")


def opening(api, card, status=201, **kwargs):
    data = kwargs.pop("data", None) or new_request(unit="FINE_GRAM", direction="debit", amount="2.312500")
    return accounts(api, f"/parties/{card['id']}/opening", status, data=data, **kwargs)


def buy(api, supplier, item, cash_amount="0", status=201):
    return accounts(api, "/purchases", status, data=purchase_payload(supplier, item, cash_amount))


def purchase_payload(supplier, item, cash_amount="0"):
    return new_request(supplierId=supplier["id"], productId=item["id"], physicalGrams="2.500",
                       metalGrams="2.500", cost="800.00", cashAmount=cash_amount)


def settle(api, source, mode, data, status=201, **kwargs):
    path = "purchases" if mode == "payments" else "sales"
    return accounts(api, f"/{path}/{source['id']}/{mode}", status, data=data, **kwargs)


def check_balances(api, supplier, customer, expected):
    pieces = inventory(api)["pieces"]
    equal("Stok | kasa TL | tedarikçi TL | müşteri TL",
          expected, [sum(piece["available"] for piece in pieces), cash(api)["day"]["expectedCash"],
                     statement(api, supplier)["balanceTry"], statement(api, customer)["balanceTry"]])


def ledger(api, card):
    return [[row[key] for key in ("kind", "unit", "debit", "credit", "balance", "sourceId")]
            for row in statement(api, card)["entries"]]


def fixtures(db):
    sale_fixtures(db)
    db.sql("""
        UPDATE pricing.branch_membership
        SET can_manage_accounts = true, can_manage_purchases = true, can_collect_receivables = true
        WHERE subject IN ('fixture-a', 'fixture-b');
        UPDATE pricing.branch_membership SET can_collect_receivables = true WHERE subject = 'fixture-cashier';
        """, role=MIGRATION_ROLE)
    db.env["ConnectionStrings__Pricing"] = db.env["ConnectionStrings__Pricing"].replace("Maximum Pool Size=1", "Maximum Pool Size=4")


def layout(db):
    equal("Yeni tablolar ve RLS", "entry,party,purchase,settlement", db.sql("""
        SELECT string_agg(relname, ',' ORDER BY relname) FROM pg_class
        WHERE relnamespace = 'accounts'::regnamespace AND relkind = 'r' AND relrowsecurity
          AND relname IN ('entry', 'party', 'purchase', 'settlement')
        """))
    equal("Yeni tablolar boş", "0|0|0|0", db.sql("""
        SELECT (SELECT count(*) FROM accounts.party), (SELECT count(*) FROM accounts.entry),
               (SELECT count(*) FROM accounts.purchase), (SELECT count(*) FROM accounts.settlement)
        """))


def existing(db):
    db.migrate(accounts=False)
    sale_fixtures(db)
    db.seed_rate()
    before = db.persisted_rows()
    sale_id, refund_id = uuid4(), uuid4()
    seed_legacy_stock(db)
    with db.api(fixture=True) as (api, _):
        day = start(api)
        db.sql(f"""
            INSERT INTO cash.movement (branch_id, day_id, id, kind, amount, reason, operation_reference, actor_subject, occurred_at)
            VALUES (1, '{day['id']}', '{sale_id}', 'sale_cash', 1250, 'Sentetik 06 satış', '{sale_id}', 'fixture-a', now()),
                   (1, '{day['id']}', '{refund_id}', 'refund_cash', 1250, 'Sentetik 06 iade', '{sale_id}', 'fixture-a', now());
            INSERT INTO sales.sale VALUES (1, '{sale_id}', gen_random_uuid(), 'fixture-a');
            INSERT INTO sales.sale_line SELECT 1, '{sale_id}', id, 'Gümüş kolye ucu', 1250 FROM inventory.piece;
            INSERT INTO sales.refund VALUES (1, '{refund_id}', '{sale_id}', 'fixture-a');
            INSERT INTO inventory.stock_movement (branch_id, piece_id, sale_id, kind, actor_subject)
            SELECT 1, id, '{sale_id}', event, 'fixture-a' FROM inventory.piece CROSS JOIN (VALUES ('sold'), ('returned')) AS e(event);
            """, role=MIGRATION_ROLE)
        closed = close(api, day, "2000.00")
        db.file(MIGRATION, MIGRATION_ROLE)
        layout(db)
        db.file("db/migrations/012_purchase_documents_and_sale_baskets.sql", MIGRATION_ROLE)
        equal("Kapanış, stok ve fiyatlar korundu", [closed, True, before],
              [cash(api)["day"], inventory(api, "/pieces/BK-D000001")["available"], db.persisted_rows()])
        equal("006 migration asıl satış ve iade kasa bağlantısını korudu",
              f"{sale_id}|1250.00|{refund_id}|1250.00|{day['id']}", db.sql(f"""
                SELECT s.id, s.cash_amount, r.id, r.cash_amount, r.day_id
                FROM sales.sale s JOIN sales.refund r ON (s.branch_id, s.id) = (r.branch_id, r.sale_id)
                WHERE s.id = '{sale_id}' AND r.id = '{refund_id}'
                """, role=MIGRATION_ROLE))
        granted = accounts(api)["permissions"]
        equal("Eski üyeye yeni yazım izni otomatik verilmez", [False] * 4, list(granted.values()))


def demo(db, api):
    supplier, customer = party(api, "supplier"), party(api, "customer")
    item = product(api)
    start(api)
    check_balances(api, supplier, customer, [0, "2000.00", "0.00", "0.00"])
    purchase = buy(api, supplier, item)
    check_balances(api, supplier, customer, [1, "2000.00", "800.00", "0.00"])
    payment = settle(api, purchase, "payments", new_request(amount="300.00"))
    check_balances(api, supplier, customer, [1, "1700.00", "500.00", "0.00"])
    sale = sales(api, status=201, data=payload(purchase) | {"customerId": customer["id"], "cashAmount": "500.00"})
    check_balances(api, supplier, customer, [0, "2200.00", "500.00", "750.00"])
    collection = settle(api, sale, "collections", new_request(amount="250.00"), subject=CASHIER)
    check_balances(api, supplier, customer, [0, "2450.00", "500.00", "500.00"])
    equal("Alım maliyeti ve mevcut ürün satış fiyatı", ["800.00", "1250.00"],
          [statement(api, supplier)["purchases"][0]["cost"], inventory(api)["products"][0]["salePriceTry"]])
    equal("Tedarikçi ekstre satırları", [
        ["purchase", "TRY", "800.00", "0.00", "800.00", purchase["id"]],
        ["settlement", "TRY", "0.00", "300.00", "500.00", purchase["id"]],
    ], ledger(api, supplier))
    equal("Müşteri ekstre satırları", [
        ["sale", "TRY", "750.00", "0.00", "750.00", sale["id"]],
        ["settlement", "TRY", "0.00", "250.00", "500.00", sale["id"]],
    ], ledger(api, customer))
    equal("Kasa hareketi kimliği, kaynak referansı ve tutarlar", sorted([
        (payment["id"], "supplier_payment", purchase["id"], "300.00"),
        (sale["id"], "sale_cash", sale["id"], "500.00"),
        (collection["id"], "customer_collection", sale["id"], "250.00"),
    ]), sorted(tuple(entry[key] for key in ("id", "kind", "reference", "amount")) for entry in cash(api)["day"]["movements"]))


def opening_units(db, api):
    customer = party(api, "customer")
    request = new_request(unit="TRY", direction="credit", amount="0.25")
    saved = opening(api, customer, data=request)
    equal("Aynı açılış anahtarı", saved, opening(api, customer, 200, data=request))
    opening(api, customer)
    equal("TL ve has gram bakiye ve hareketleri", [
        ["opening", "TRY", "0.00", "0.25", "-0.25", saved["id"]],
        ["opening", "FINE_GRAM", "2.312500", "0.000000", "2.312500"],
    ], [ledger(api, customer)[0], ledger(api, customer)[1][:-1]])
    account = statement(api, customer)
    equal("Bağımsız son bakiyeler", ["-0.25", "2.312500", []],
          [account["balanceTry"], account["balanceFineGrams"], account["openSources"]])
    equal("İkinci açılış reddi", "opening_conflict",
          opening(api, customer, 409, data=new_request(unit="TRY", direction="credit", amount="10.00"))["status"])
    equal("Yedi ondalık basamak reddi", "invalid_opening",
          opening(api, customer, 400, data=new_request(unit="FINE_GRAM", direction="debit", amount="2.3125001"))["status"])
    equal("Nakit hareket yok", None, cash(api)["day"])


def launch_sale(api, customer, paid):
    item = product(api)
    piece = inventory(api, "/pieces", 201, data=receipt(item))
    data = payload(piece) | {"customerId": customer["id"], "cashAmount": paid}
    sale = sales(api, status=201, data=data)
    equal("Vadeli satış tekrarı", sale, sales(api, data=data))
    return sale


def return_sale(db, api, paid, collected):
    supplier, customer = party(api, "supplier"), party(api, "customer")
    start(api)
    sale = launch_sale(api, customer, paid)
    if collected != "0":
        settle(api, sale, "collections", new_request(amount=collected))
    due, refundable = ("1250.00", "0.00") if paid == "0" else ("500.00", "750.00")
    equal("İade öncesi açık borç ve fiili nakit", {"due": due, "refundableCash": refundable},
          sales(api, f"/{sale['id']}", subject=MANAGER)["balance"])
    result = refund(api, sale)
    equal("Nakit iade", refundable, result["amount"])
    check_balances(api, supplier, customer, [1, "2000.00", "0.00", "0.00"])
    equal("Borç ters kaydı", ["refund", "TRY", "0.00", due, "0.00", sale["id"]], ledger(api, customer)[-1])
    equal("İade sonrası tahsilat", "amount_exceeds_due",
          settle(api, sale, "collections", new_request(amount="1"), 409)["status"])
    refund(api, sale, 409)
    kinds = sorted(entry["kind"] for entry in cash(api)["day"]["movements"])
    equal("Sıfır tutarlı kasa satırı yazılmadı", [] if paid == "0" else ["customer_collection", "refund_cash", "sale_cash"], kinds)


def paid_purchase(db, api):
    supplier, customer = party(api, "supplier"), party(api, "customer")
    item = product(api)
    request = purchase_payload(supplier, item, "300")
    accounts(api, "/purchases", 409, data=request)
    equal("Kapalı kasa ile peşin alımda stok yok", [], inventory(api)["pieces"])
    start(api)
    purchase = accounts(api, "/purchases", 201, data=request)
    equal("Alım aynı istekle tek parça", purchase, accounts(api, "/purchases", 200, data=request))
    equal("Değişen maliyetle tekrar", "purchase_conflict",
          accounts(api, "/purchases", 409, data=request | {"cost": "900"})["status"])
    check_balances(api, supplier, customer, [1, "1700.00", "500.00", "0.00"])
    equal("İlk nakit ve alım kaydı aynı kimlikle bağlı", [purchase["id"], purchase["id"], "purchase_cash", "300.00"],
          [cash(api)["day"]["movements"][0][key] for key in ("id", "reference", "kind", "amount")])
    buy(api, supplier, item, "800")
    check_balances(api, supplier, customer, [2, "900.00", "500.00", "0.00"])


def denied(db, api):
    supplier, customer = party(api, "supplier"), party(api, "customer")
    item = product(api)
    start(api)
    purchase = buy(api, supplier, item)
    sale = sales(api, status=201, data=payload(purchase) | {"customerId": customer["id"], "cashAmount": "500"})
    accounts(api, status=401, subject=None)
    accounts(api, status=404, branch=2)
    accounts(api, f"/parties/{supplier['id']}", 404, branch=2, subject="fixture-b")
    accounts(api, f"/parties/{supplier['id']}", subject=VIEWER)
    accounts(api, "/parties", 403, subject=VIEWER, data=new_request(kind="supplier", name="Ret"))
    opening(api, supplier, 403, subject=VIEWER)
    accounts(api, "/purchases", 403, subject=CASHIER, data=purchase_payload(supplier, item))
    accounts(api, "/purchases", 404, subject="fixture-b", branch=2, data=purchase_payload(supplier, item))
    accounts(api, "/purchases", 404, data=purchase_payload(customer, item))
    settle(api, purchase, "payments", new_request(amount="10"), 403, subject=CASHIER)
    settle(api, purchase, "payments", new_request(amount="10"), 404, subject="fixture-b", branch=2)
    settle(api, sale, "collections", new_request(amount="10"), 403, subject=VIEWER)
    settle(api, sale, "collections", new_request(amount="10"), 404, subject="fixture-b", branch=2)
    refund(api, sale, 403, subject=CASHIER)
    move(api, cash(api)["day"], movement("customer_collection"), 400)
    equal("App rolü RLS şube kapsamı", "0\n0", db.sql("""
        BEGIN;
        SET LOCAL pricing.auth_subject = 'fixture-b';
        SET LOCAL pricing.branch_id = '2';
        SELECT count(*) FROM accounts.party;
        SELECT count(*) FROM accounts.entry;
        ROLLBACK;
        """, role=APP_ROLE))
    denied_write = db.sql("""
        BEGIN;
        SET LOCAL pricing.auth_subject = 'fixture-a-viewer';
        SET LOCAL pricing.branch_id = '1';
        INSERT INTO accounts.party VALUES (1, gen_random_uuid(), 'supplier', 'Ret', 'fixture-a-viewer');
        """, role=APP_ROLE, check=False)
    equal("Üye rolünde yazım politikası", True, denied_write.returncode != 0 and "42501" in denied_write.stderr)
    check_balances(api, supplier, customer, [0, "2500.00", "800.00", "750.00"])


def race(db, api, mode, retry):
    start(api)
    customer = party(api, "customer")
    supplier = party(api, "supplier")
    source = buy(api, supplier, product(api)) if mode == "payments" else launch_sale(api, customer, "500")
    first = new_request(amount="500.00")
    second = first if retry else new_request(amount="500.00")
    barrier = Barrier(2)

    def send(data):
        barrier.wait(timeout=5)
        return settle(api, source, mode, data, None)

    with ThreadPoolExecutor(max_workers=2) as pool:
        left, right = pool.map(send, (first, second))
    equal("Eşzamanlı durum kodları", [200, 201] if retry else [201, 409], sorted((left[0], right[0])))
    if retry:
        equal("Tek özgün işlem sonucu", left[1], right[1])
        equal("Anahtar farklı tutarla kullanılırsa", "settlement_conflict",
              settle(api, source, mode, first | {"amount": "100"}, 409)["status"])
        equal("Sonraki tekrar özgün sonucu verir", "500.00",
              settle(api, source, mode, first, 200)["amount"])
    else:
        loser = left if left[0] == 409 else right
        equal("Açık tutar aşımı", "amount_exceeds_due", loser[1]["status"])
    equal("Bir işlem ve bir bağlı kasa hareketi", "1|1", db.sql("""
        SELECT count(*), count(m.id) FROM accounts.settlement s
        JOIN cash.movement m ON (m.branch_id, m.id, m.amount) = (s.branch_id, s.id, s.amount)
        """))
    if mode == "payments":
        check_balances(api, supplier, customer, [1, "1500.00", "300.00", "0.00"])
    else:
        check_balances(api, supplier, customer, [0, "3000.00", "0.00", "250.00"])
    if retry:
        day = cash(api)["day"]
        close(api, day, day["expectedCash"])
        equal("Kapanış sonrası tekrar", "500.00", settle(api, source, mode, first, 200)["amount"])


def table_counts(db):
    return db.sql("""
        SELECT (SELECT count(*) FROM inventory.piece WHERE active_sale_id IS NULL),
               (SELECT count(*) FROM inventory.piece), (SELECT count(*) FROM inventory.stock_movement),
               (SELECT count(*) FROM sales.sale), (SELECT count(*) FROM sales.refund),
               (SELECT count(*) FROM accounts.purchase), (SELECT count(*) FROM accounts.settlement),
               (SELECT count(*) FROM accounts.entry), (SELECT count(*) FROM cash.movement)
        """)


def rollback(db, api, phase):
    start(api)
    supplier, customer = party(api, "supplier"), party(api, "customer")
    item = product(api)
    if phase in ("sale-entry", "refund-entry", "collection-entry"):
        piece = inventory(api, "/pieces", 201, data=receipt(item))
        data = payload(piece) | {"customerId": customer["id"], "cashAmount": "500.00"}
        if phase != "sale-entry":
            sale = sales(api, status=201, data=data)
    table, condition, staged = {
        "purchase-stock": ("inventory.stock_movement", "NEW.kind = 'received'", "EXISTS (SELECT FROM inventory.piece WHERE id = NEW.piece_id)"),
        "purchase-cash": ("cash.movement", "NEW.kind = 'purchase_cash'", "EXISTS (SELECT FROM accounts.purchase WHERE id = NEW.id)"),
        "purchase-entry": ("accounts.entry", "NEW.kind = 'purchase'", "EXISTS (SELECT FROM cash.movement WHERE id = NEW.id)"),
        "sale-entry": ("accounts.entry", "NEW.kind = 'sale'", "EXISTS (SELECT FROM cash.movement WHERE id = NEW.id)"),
        "refund-entry": ("accounts.entry", "NEW.kind = 'refund'", "EXISTS (SELECT FROM cash.movement WHERE id = NEW.id)"),
        "collection-entry": ("accounts.entry", "NEW.kind = 'settlement'", "EXISTS (SELECT FROM cash.movement WHERE id = NEW.id)"),
    }[phase]
    db.sql(f"""
        CREATE SEQUENCE accounts.test_staged;
        CREATE FUNCTION accounts.reject_write() RETURNS trigger LANGUAGE plpgsql
        SECURITY DEFINER SET search_path TO pg_catalog AS $$
        BEGIN
            IF {staged} THEN
                PERFORM nextval('accounts.test_staged');
            END IF;
            RAISE EXCEPTION 'sentetik işlem ortası hata';
        END;
        $$;
        CREATE TRIGGER reject_write BEFORE INSERT ON {table} FOR EACH ROW WHEN ({condition})
        EXECUTE FUNCTION accounts.reject_write();
        """, role=MIGRATION_ROLE)
    before = table_counts(db)
    if phase.startswith("purchase"):
        buy(api, supplier, item, "300", 503)
    elif phase == "sale-entry":
        sales(api, status=503, data=data)
    elif phase == "refund-entry":
        refund(api, sale, 503)
    else:
        settle(api, sale, "collections", new_request(amount="250"), 503)
    equal("Hatadan önce ilgili yazım PostgreSQL işleminde görünür", "t", db.sql(
        "SELECT is_called FROM accounts.test_staged"))
    equal("Stok, hareket, satış, iade, alım, ödeme, cari ve kasa sayaçları korundu", before, table_counts(db))


CASES = {
    "A07-MIGRATION[empty]": ("Boş DB’de 001–006, dört boş ve RLS etkin cari tablo.", None),
    "A07-MIGRATION[existing]": ("06 satış, iade, stok, kapanış, üyelik ve fiyat korunur.", None),
    "A07-DEMO": ("Vadeli alım 800, ödeme 300, satış 1250/500, tahsilat 250; stok 0, kasa 2450, iki borç 500.", demo),
    "A07-OPENING[TRY,FINE_GRAM]": ("−0,25 TL ve 2,312500 g ayrı; geçersiz ölçek ve ikinci açılış reddi.", opening_units),
    "A07-PURCHASE[300,800]": ("Kısmi ve tam peşin alımlarda ayrı nakit ve stok, alım tekrarı idempotent.", paid_purchase),
    "A07-REFUND[0,0]": ("Tam veresiye iade, 1250 ters cari ve sıfır kasa hareketi.", lambda db, api: return_sale(db, api, "0", "0")),
    "A07-REFUND[500,250]": ("750 TL nakit iade, 500 TL ters cari ve stok dönüşü.", lambda db, api: return_sale(db, api, "500", "250")),
    "A07-AUTH": ("401/403/404, şube dışı kaynaklar, RLS ve manuel ticari hareket reddi.", denied),
    **{f"A07-{test}[{mode},500]": (
        "Aynı istek iki eşzamanlı çağrıda tek hareket." if retry else "İki eşzamanlı farklı istek açık borcu aşmaz.",
        lambda db, api, mode=mode, retry=retry: race(db, api, mode, retry))
       for test, retry in (("RETRY", True), ("RACE", False)) for mode in ("payments", "collections")},
    **{f"A07-ROLLBACK[{phase}]": ("Ara yazım hatası 503 ve tüm kalıcı sayaçlar aynı.",
           lambda db, api, phase=phase: rollback(db, api, phase))
       for phase in ("purchase-stock", "purchase-cash", "purchase-entry", "sale-entry", "refund-entry", "collection-entry")},
}


def run_case(case):
    with tempfile.TemporaryDirectory(prefix="bkp-ledger-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            if case == "A07-MIGRATION[existing]":
                existing(db)
                return
            db.migrate()
            if case == "A07-MIGRATION[empty]":
                layout(db)
                return
            fixtures(db)
            with db.api(fixture=True) as (api, _):
                CASES[case][1](db, api)
        finally:
            db.control("stop", check=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    args = parser.parse_args()
    print(f"{args.case} | Beklenen: {CASES[args.case][0]}", flush=True)
    try:
        run_case(args.case)
    except Blocked as error:
        print(f"{args.case} | Bloke | {error}", file=sys.stderr)
        sys.exit(77)
    print(f"{args.case} | Geçti", flush=True)
