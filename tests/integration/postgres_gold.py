"""Verify gold intake, exchange and reversal against isolated PostgreSQL and the API."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import sys
import tempfile
from uuid import uuid4

from postgres_accounts import fixtures as account_fixtures, opening, party, settle, statement
from postgres_cash import call as cash, close, move, movement, start
from postgres_inventory import call as inventory, product, receipt
from postgres_pricing import APP_ROLE, Blocked, Cluster, MIGRATION_ROLE, equal, http
from postgres_sales import CASHIER, MANAGER, VIEWER, payload, refund, sales

MIGRATION = "db/migrations/007_gold_trade.sql"


def gold(api, path="", status=200, *, subject=MANAGER, branch=1, data=None):
    return http(api, f"/api/v1/admin/branches/{branch}/gold{path}", status,
                headers={"X-Test-Subject": subject} if subject else None,
                method="GET" if data is None else "POST", body=data)


def input_for(customer, barcode=None, agreed="800.00", settlement="cash"):
    return {"requestId": str(uuid4()), "weighing": {"customerId": customer["id"],
            "physicalGrams": "2.750", "metalGrams": "2.500", "fineness": 750, "agreedAmount": agreed},
            "barcode": barcode, "expectedSaleAmount": "1250.00" if barcode else None,
            "expectedUnitPrice": "800.00", "settlement": settlement}


def quote(api, data, status=200):
    return gold(api, "/quote", status, data={key: data[key] for key in ("weighing", "barcode")})


def record(api, data, status=201, **kwargs):
    return gold(api, "/receipts", status, data=data, **kwargs)


def prepare(api, *, open_cash=True):
    customer = party(api, "customer")
    item = product(api)
    piece = inventory(api, "/pieces", 201, data=receipt(item))
    if open_cash:
        start(api)
    return customer, piece


def snapshot(api, customer, expected):
    stock = inventory(api)["pieces"]
    snapshot = gold(api)
    day = cash(api)["day"]
    account = statement(api, customer)
    actual = [sum(part["available"] for part in stock), snapshot["balanceFineGrams"],
              sum(lot["status"] == "available" for lot in snapshot["lots"]), len(snapshot["movements"]),
              day["expectedCash"] if day else None, len(day["movements"]) if day else 0,
              account["balanceTry"], account["balanceFineGrams"]]
    equal("Satılabilir stok | Has gram | Elde hurda | Altın hareketi | TL kasa | TL hareketi | Cari TL | Cari has gram", expected, actual)
    return snapshot


def counts(db):
    return db.sql("""
        SELECT (SELECT count(*) FROM inventory.piece WHERE active_sale_id IS NULL),
               (SELECT count(*) FROM inventory.stock_movement),
               (SELECT count(*) FROM sales.sale),
               (SELECT count(*) FROM sales.sale_line),
               (SELECT count(*) FROM sales.refund),
               (SELECT count(*) FROM gold.receipt),
               (SELECT count(*) FROM gold.movement),
               (SELECT count(*) FROM cash.movement),
               (SELECT count(*) FROM accounts.entry)
        """)


def reverse_request(cash_delta="0.00", due="0.00"):
    return {"requestId": str(uuid4()), "productReturned": True, "expectedCashDelta": cash_delta, "expectedDue": due}


def reverse(api, trade, data, status=201, **kwargs):
    return gold(api, f"/trades/{trade['id']}/reverse", status, data=data, **kwargs)


def withdraw(api, lot, data, status=201, **kwargs):
    return gold(api, f"/receipts/{lot['id']}/withdraw", status, data=data, **kwargs)


def fixtures(db):
    account_fixtures(db)
    db.sql("""
        UPDATE pricing.branch_membership SET can_buy_gold = true, can_exchange_gold = true, can_manage_gold = true
            WHERE subject IN ('fixture-a','fixture-b');
        UPDATE pricing.branch_membership SET can_buy_gold = true, can_exchange_gold = true WHERE subject = 'fixture-cashier';
        """, role=MIGRATION_ROLE)
    db.sql("""
        INSERT INTO pricing.market_quote (branch_id, symbol, direction, amount, observed_at, received_at)
        VALUES (1, 'XAU_FINE_GRAM', 'BUY', 800, now(), now())
        """, role=MIGRATION_ROLE)


def layout(db):
    equal("İki RLS etkin altın tablosu", "movement,receipt", db.sql("""
        SELECT string_agg(relname, ',' ORDER BY relname) FROM pg_class
        WHERE relnamespace = 'gold'::regnamespace AND relkind = 'r' AND relrowsecurity
        """))
    equal("Boş altın tablosu sayaçları", "0|0", db.sql("SELECT (SELECT count(*) FROM gold.receipt), (SELECT count(*) FROM gold.movement)"))


def migrate_existing(db):
    db.migrate(gold=False)
    account_fixtures(db)
    db.seed_rate()
    sale_id = str(uuid4())
    with db.api(fixture=True) as (api, _):
        customer, piece = prepare(api)
        opening(api, customer)
        cash_day = cash(api)["day"]
        db.sql(f"""
            INSERT INTO sales.sale (branch_id, id, request_id, actor_subject, customer_id, cash_amount, cash_movement_id, day_id, occurred_at)
                VALUES (1, '{sale_id}', gen_random_uuid(), 'fixture-a', '{customer['id']}', 500, '{sale_id}', '{cash_day['id']}', now());
            INSERT INTO sales.sale_line SELECT 1, '{sale_id}', i.id, 'Gümüş kolye ucu', 1250 FROM inventory.piece i;
            UPDATE inventory.piece SET active_sale_id = '{sale_id}' WHERE branch_id = 1;
            INSERT INTO inventory.stock_movement (branch_id, piece_id, sale_id, kind, actor_subject)
                SELECT 1, id, '{sale_id}', 'sold', 'fixture-a' FROM inventory.piece i;
            INSERT INTO cash.movement (branch_id, day_id, id, kind, amount, reason, operation_reference, actor_subject, occurred_at)
                VALUES (1, '{cash_day['id']}', '{sale_id}', 'sale_cash', 500, 'Sentetik 07', '{sale_id}', 'fixture-a', now());
            INSERT INTO accounts.entry (branch_id, id, party_id, kind, unit, amount, is_debit, sale_id, actor_subject, occurred_at)
                VALUES (1, '{sale_id}', '{customer['id']}', 'sale', 'TRY', 750, true, '{sale_id}', 'fixture-a', now());
            """, role=MIGRATION_ROLE)
        settle(api, {"id": sale_id}, "collections", {"requestId": str(uuid4()), "amount": "250.00"})
        entry_values = """SELECT id, kind, unit, amount, is_debit, sale_id, settlement_id
                          FROM accounts.entry ORDER BY sequence"""
        entries_before = db.sql(entry_values, role=MIGRATION_ROLE)
        observed = [cash(api), inventory(api), db.persisted_rows()]
        db.file(MIGRATION, MIGRATION_ROLE)
        layout(db)
        for name in ("008_market_prices.sql", "009_user_access.sql", "010_single_business_admin.sql", "013_commerce_payments.sql"):
            db.file(f"db/migrations/{name}", MIGRATION_ROLE)
        equal("07 kasa, stok ve fiyatlar korundu", observed, [cash(api), inventory(api), db.persisted_rows()])
        equal("07 cari hareketleri korundu", entries_before, db.sql(entry_values, role=MIGRATION_ROLE))
        balance = statement(api, customer)
        equal("07 ekstre bakiyeleri", ["500.00", "2.312500"], [balance["balanceTry"], balance["balanceFineGrams"]])
        equal("Eski üyelerin altın yazma izinleri kapalı", [False] * 4, list(gold(api)["permissions"].values()))
        restored = sales(api, f"/{sale_id}", subject=MANAGER)
        equal("07 satış referansı ve nakit/iade önizlemesi", [sale_id, piece["barcode"], "750.00", "500.00"],
              [restored["sale"]["id"], restored["sale"]["barcode"], restored["balance"]["refundableCash"], restored["balance"]["due"]])
        result = refund(api, restored["sale"])
        equal("07 normal iade, cari ters kayıt ve stok dönüşü", ["750.00", "2000.00", "0.00", True],
              [result["amount"], cash(api)["day"]["expectedCash"], statement(api, customer)["balanceTry"],
               inventory(api, f"/pieces/{piece['barcode']}")["available"]])


def purchase(db, api):
    customer, _ = prepare(api)
    opening(api, customer, data={"requestId": str(uuid4()), "unit": "FINE_GRAM", "direction": "debit", "amount": "1.000000"})
    data = input_for(customer)
    preview = quote(api, data)
    equal("Ondalık tartım, şube alış kuru, anlaşılan tutar", ["1.875000", "800.00", "1500.00", "800.00"],
          [preview[key] for key in ("fineGrams", "pricePerFineGram", "referenceValue", "agreedAmount")])
    saved = record(api, data)
    equal("Alım tekrarı özgün kayıt", saved, record(api, data, 200))
    observed = snapshot(api, customer, [1, "1.875000", 1, 1, "1200.00", 1, "0.00", "1.000000"])
    equal("Aynı kaynak, has gram bir kez", [saved["id"], saved["id"], "1.875000"],
          [observed["lots"][0]["receipt"]["id"], observed["movements"][0]["receiptId"], observed["movements"][0]["fineGrams"]])
    equal("Alımın bağlı TL çıkışı", ["gold_purchase", saved["id"], "800.00"],
          [cash(api)["day"]["movements"][0][key] for key in ("kind", "reference", "amount")])
    departure = {"requestId": str(uuid4()), "reason": "Sentetik eritme çıkışı"}
    left = withdraw(api, saved, departure)
    equal("Altın çıkışında kaynak ve tekrar", [saved["id"], left], [left["receiptId"], withdraw(api, saved, departure, 200)])
    withdraw(api, saved, departure | {"requestId": str(uuid4())}, 409)
    snapshot(api, customer, [1, "0.000000", 0, 2, "1200.00", 1, "0.00", "1.000000"])


def trade(db, api, agreed, settlement, delta):
    customer, piece = prepare(api)
    data = input_for(customer, piece["barcode"], agreed, settlement)
    preview = quote(api, data)
    equal("Takas önizlemesi ürün ve tarife", [piece["barcode"], "1250.00", "1.875000", delta],
          [preview[key] for key in ("barcode", "saleAmount", "fineGrams", "difference")])
    trade = record(api, data, subject=CASHIER)
    table = {"450.00": "2450.00", "-250.00": "1750.00", "0.00": "2000.00"}
    due = delta if settlement == "account" else "0.00"
    cash_delta = delta if settlement == "cash" else "0.00"
    snapshot(api, customer, [0, "1.875000", 1, 1, table[cash_delta], int(settlement == "cash"), due, "0.000000"])
    equal("Takas, satış ve fiziki çıkış tek kaynağa bağlı", "1|1|1", db.sql(f"""
        SELECT count(*), count(s.id), count(m.id) FROM gold.receipt r
        JOIN sales.sale s ON (s.branch_id, s.id) = (r.branch_id, r.sale_id) AND s.is_exchange
        JOIN inventory.stock_movement m ON (m.branch_id, m.sale_id) = (s.branch_id, s.id) AND m.kind = 'sold'
        WHERE r.id = '{trade['id']}'
        """))
    equal("Normal iade takas için kapalı", "exchange_sale", refund(api, trade, 409)["status"])
    equal("Asıl takas ekranda bulunur", trade, gold(api, f"/trades/{trade['id']}")["trade"])


def reversal(db, api, agreed, settlement, collected, reverse_delta, due):
    customer, piece = prepare(api)
    before = [inventory(api)["pieces"][0]["available"], cash(api)["day"]["expectedCash"], statement(api, customer)["balanceTry"]]
    saved = record(api, input_for(customer, piece["barcode"], agreed, settlement))
    if collected:
        older = gold(api, f"/trades/{saved['id']}")["reversal"]
        settle(api, saved, "collections", {"requestId": str(uuid4()), "amount": collected})
        bad = reverse(api, saved, reverse_request(older["cashDelta"], older["dueReversed"]), 409)
        equal("Eski iade tutarına onay ret", "reversal_changed", bad["status"])

    details = gold(api, f"/trades/{saved['id']}")
    equal("Fiziksel ürün ve hurda elde, iade ve cari planı", [True, None, {"cashDelta": reverse_delta, "dueReversed": due}],
          [details["productReturnable"], details["exit"], details["reversal"]])
    data = reverse_request(reverse_delta, due)
    equal("Fiziki teslim onayı zorunlu", "invalid_reversal",
          reverse(api, saved, data | {"productReturned": False}, 400)["status"])
    movement = reverse(api, saved, data)
    equal("Aynı iade anahtarı tek sonuç", movement, reverse(api, saved, data, 200))
    equal("Yeni anahtarla ikinci iade", "already_reversed",
          reverse(api, saved, data | {"requestId": str(uuid4())}, 409)["status"])
    equal("İlk stok, kasa ve cari değerlerine döner", before,
          [inventory(api)["pieces"][0]["available"], cash(api)["day"]["expectedCash"], statement(api, customer)["balanceTry"]])
    snapshot(api, customer, [1, "0.000000", 0, 2, "2000.00", 2 if settlement == "cash" or collected else 0, "0.00", "0.000000"])
    equal("İade asıl takas referansına bağlı", [saved["id"], movement],
          [movement["receiptId"], gold(api, f"/trades/{saved['id']}")["exit"]])
    if settlement == "account":
        equal("İade sonrası tahsilat ret", "amount_exceeds_due", settle(api, saved, "collections",
              {"requestId": str(uuid4()), "amount": "0.01"}, 409)["status"])


def unavailable(db, api):
    customer, piece = prepare(api)
    trade = record(api, input_for(customer, piece["barcode"]))
    withdraw(api, trade, {"requestId": str(uuid4()), "reason": "Sentetik rafineri teslimi"})
    previous = counts(db)
    equal("Takas ekranında hurda çıkışı görünür", "withdrawn", gold(api, f"/trades/{trade['id']}")["exit"]["kind"])
    equal("Hurda elde değil", "scrap_unavailable", reverse(api, trade, reverse_request("-450.00"), 409)["status"])
    equal("Başarısız iadede tüm kayıtlar korundu", previous, counts(db))
    snapshot(api, customer, [0, "0.000000", 0, 2, "2450.00", 1, "0.00", "0.000000"])


def invalid(db, api, changed):
    customer, _ = prepare(api)
    data = input_for(customer)
    data["weighing"].update(changed)
    equal("Önizleme tartım ret", "invalid_weighing", quote(api, data, 400)["status"])
    equal("Yazım tartım ret", "invalid_weighing", record(api, data, 400)["status"])
    snapshot(api, customer, [1, "0.000000", 0, 0, "2000.00", 0, "0.00", "0.000000"])


def closed_cash(db, api):
    customer, piece = prepare(api, open_cash=False)
    normal = input_for(customer)
    swap = input_for(customer, piece["barcode"], "1250.00", "none")
    equal("Açılmamış kasa", "cash_not_open", record(api, normal, 409)["status"])
    day = start(api)
    close(api, day, "2000.00")
    equal("Kapalı kasa nakit hurda alımını engeller", "cash_closed", record(api, normal, 409)["status"])
    equal("Kapalı kasa sıfır fark takasını engeller", "cash_closed", record(api, swap, 409)["status"])
    snapshot(api, customer, [1, "0.000000", 0, 0, "2000.00", 0, "0.00", "0.000000"])


def auth(db, api):
    customer, piece = prepare(api)
    data = input_for(customer, piece["barcode"])
    gold(api, status=401, subject=None)
    gold(api, status=404, branch=2)
    record(api, data, 403, subject=VIEWER)
    record(api, data, 404, subject="fixture-b", branch=2)
    trade = record(api, data, subject=CASHIER)
    gold(api, f"/trades/{trade['id']}", 403, subject=CASHIER)
    gold(api, f"/trades/{trade['id']}", 404, subject="fixture-b", branch=2)
    reverse(api, trade, reverse_request("-450.00"), 403, subject=CASHIER)
    reverse(api, trade, reverse_request("-450.00"), 404, subject="fixture-b", branch=2)
    withdraw(api, trade, {"requestId": str(uuid4()), "reason": "Sentetik"}, 403, subject=CASHIER)
    equal("SQL RLS çapraz şube", "0\n0", db.sql("""
        BEGIN;
        SET LOCAL pricing.auth_subject = 'fixture-b';
        SET LOCAL pricing.branch_id = '2';
        SELECT count(*) FROM gold.receipt;
        SELECT count(*) FROM gold.movement;
        ROLLBACK;
        """, role=APP_ROLE))
    move(api, cash(api)["day"], movement("exchange_cash_in"), 400)
    snapshot(api, customer, [0, "1.875000", 1, 1, "2450.00", 1, "0.00", "0.000000"])


def race(db, api, mode):
    customer, piece = prepare(api)
    data = input_for(customer, piece["barcode"] if mode != "purchase-retry" else None)
    barrier = Barrier(2)

    def go(action):
        barrier.wait(timeout=5)
        return action()

    create = lambda: record(api, data, None, subject=CASHIER)
    other = (lambda: sales(api, status=None, data=payload(piece))) if mode == "sale-race" else create
    with ThreadPoolExecutor(max_workers=2) as pool:
        left, right = pool.map(go, (create, other))
    expected = [201, 409] if mode == "sale-race" else [200, 201]
    equal("Eşzamanlı istek HTTP durumları", expected, sorted((left[0], right[0])))
    if mode == "sale-race":
        failure = left if left[0] == 409 else right
        equal("Kaybeden tekil stok reddi", "piece_unavailable", failure[1]["status"])
        equal("Tek stok çıkışı, satış ve kasa hareketi", "1|1|1", db.sql("""
            SELECT (SELECT count(*) FROM sales.sale), (SELECT count(*) FROM cash.movement),
                (SELECT count(*) FROM inventory.stock_movement WHERE kind = 'sold')
            """))
    else:
        equal("Aynı istek aynı sonuç", left[1], right[1])
        changed = data | {"weighing": data["weighing"] | {"agreedAmount": "801.00"}}
        equal("Aynı anahtar farklı içerik ret", "receipt_conflict", record(api, changed, 409, subject=CASHIER)["status"])
        expected_state = [1, "1.875000", 1, 1, "1200.00", 1, "0.00", "0.000000"] if mode == "purchase-retry" else [
            0, "1.875000", 1, 1, "2450.00", 1, "0.00", "0.000000"]
        snapshot(api, customer, expected_state)


def rollback(db, api, phase):
    customer, piece = prepare(api)
    data = input_for(customer, piece["barcode"], settlement="account" if phase in ("cari", "reverse") else "cash")
    sale = record(api, data) if phase == "reverse" else None
    if sale:
        settle(api, sale, "collections", {"requestId": str(uuid4()), "amount": "150.00"})
    table, condition, staged = {
        "stock": ("inventory.stock_movement", "NEW.kind = 'sold'", "EXISTS (SELECT FROM sales.sale WHERE id = NEW.sale_id)"),
        "gold": ("gold.movement", "NEW.kind = 'received'", "EXISTS (SELECT FROM inventory.stock_movement WHERE sale_id = NEW.receipt_id)"),
        "cash": ("cash.movement", "NEW.kind = 'exchange_cash_in'", "EXISTS (SELECT FROM gold.movement WHERE receipt_id = NEW.id)"),
        "cari": ("accounts.entry", "NEW.kind = 'sale'", "EXISTS (SELECT FROM gold.movement WHERE receipt_id = NEW.sale_id)"),
        "reverse": ("gold.movement", "NEW.kind = 'reversed'", """EXISTS (SELECT FROM cash.movement WHERE id = NEW.id)
              AND EXISTS (SELECT FROM accounts.entry WHERE refund_id = NEW.id)
              AND EXISTS (SELECT FROM inventory.stock_movement WHERE sale_id = NEW.receipt_id AND kind = 'returned')"""),
    }[phase]
    db.sql(f"""
        CREATE SEQUENCE gold.staged;
        CREATE FUNCTION gold.reject_gold_test() RETURNS trigger LANGUAGE plpgsql
        SECURITY DEFINER SET search_path TO pg_catalog AS $$
        BEGIN
            IF {staged} THEN PERFORM nextval('gold.staged'); END IF;
            RAISE EXCEPTION 'sentetik yazım hatası';
        END;
        $$;
        CREATE TRIGGER reject_gold_test BEFORE INSERT ON {table} FOR EACH ROW WHEN ({condition})
        EXECUTE FUNCTION gold.reject_gold_test();
        """, role=MIGRATION_ROLE)
    before = counts(db)
    if sale:
        reverse(api, sale, reverse_request("-150.00", "300.00"), 503)
    else:
        record(api, data, 503)
    equal("Ara hatadan önce aynı transaction’da yazım gözlendi", "t", db.sql("SELECT is_called FROM gold.staged"))
    equal("Stok, kasa, altın ve cari kalıcı sayaçları korundu", before, counts(db))


def market_buy(db, api):
    customer, _ = prepare(api)
    data = input_for(customer)
    equal("Şube alış kuru", "800.00", quote(api, data)["pricePerFineGram"])
    db.sql("UPDATE pricing.market_quote SET amount=810, version=version+1 WHERE branch_id=1", role=MIGRATION_ROLE)
    equal("Yeni alış kuru", "810.00", gold(api)["pricePerFineGram"])
    equal("Eski onay", "purchase_price_changed", record(api, data, 409)["status"])
    db.sql("UPDATE pricing.market_quote SET observed_at=now()-interval '91 seconds' WHERE branch_id=1", role=MIGRATION_ROLE)
    equal("Bayat alış", None, gold(api)["pricePerFineGram"])
    db.sql("""
        INSERT INTO pricing.market_manual
            (branch_id, symbol, direction, version, amount, reason, changed_by, changed_at, expires_at)
        VALUES (1, 'XAU_FINE_GRAM', 'BUY', 1, 825, 'fixture', 'fixture-a', now(), now()+interval '5 minutes')
        """, role=MIGRATION_ROLE)
    equal("Manuel alış önceliği", "825.00", quote(api, data)["pricePerFineGram"])


def price(db, api):
    customer, piece = prepare(api)
    data = input_for(customer, piece["barcode"])
    equal("Değişen satış fiyatı", "price_changed", record(api, data | {"expectedSaleAmount": "1200.00"}, 409)["status"])
    equal("Değişen alış referansı", "purchase_price_changed", record(api, data | {"expectedUnitPrice": "799.00"}, 409)["status"])
    equal("Yönü yanlış olan cariye yazım", "invalid_settlement", record(
          api, input_for(customer, piece["barcode"], "1500.00", "account"), 400)["status"])
    equal("Eşit bedelde yalnız farksız onay", "invalid_settlement", record(
          api, input_for(customer, piece["barcode"], "1250.00", "cash"), 400)["status"])
    snapshot(api, customer, [1, "0.000000", 0, 0, "2000.00", 0, "0.00", "0.000000"])


CASES = {
    "G08-MIGRATION[empty]": ("001–007 boş veritabanında iki RLS tablosu.", None),
    "G08-MIGRATION[existing]": ("07 kayıtları ve normal iade korunur, yeni izinler kapalı.", None),
    "G08-PURCHASE[800,2.500,750]": ("1.875000 has gram, 800 TL çıkış ve 1200 TL kasa. Hurda çıkışı sonrası gram sıfır, cari has gram 1.000000.", purchase),
    **{f"G08-TRADE[{agreed},{settlement}]": (f"Net fark {delta} TL, satılabilir stok 0 ve tek hurda girişi.",
        lambda db, api, a=agreed, s=settlement, d=delta: trade(db, api, a, s, d))
        for agreed, settlement, delta in (("800", "cash", "450.00"), ("800", "account", "450.00"),
                                           ("1500", "cash", "-250.00"), ("1250", "none", "0.00"))},
    **{f"G08-REVERSE[{settlement},{agreed},{collected or '0'}]": (
        f"İade farkı {reverse_delta} TL, ters cari {due} TL. Kasa, stok, has gram ve cari işlem öncesine döner.",
        lambda db, api, a=agreed, s=settlement, c=collected, r=reverse_delta, d=due: reversal(db, api, a, s, c, r, d))
        for agreed, settlement, collected, reverse_delta, due in (("800", "cash", None, "-450.00", "0.00"),
            ("1500", "cash", None, "250.00", "0.00"), ("800", "account", "150.00", "-150.00", "300.00"),
            ("1250", "none", None, "0.00", "0.00"))},
    "G08-SCRAP[withdrawn]": ("Hurda çıkmışsa iade 409 ve kayıtlar korunur.", unavailable),
    **{f"G08-INPUT[{example}]": ("Geçersiz tartım veya milyem HTTP 400, yazım yok.",
        lambda db, api, changed=changed: invalid(db, api, changed))
        for example, changed in (("metal-0", {"metalGrams": "0"}), ("metal-over-physical", {"metalGrams": "2.751"}),
            ("3.0001g", {"physicalGrams": "3.0001"}), ("milyem-0", {"fineness": 0}), ("milyem-1001", {"fineness": 1001}))},
    "G08-CASH[closed]": ("Açık kasa yoksa veya kapalıysa işlem 409, yazım yok.", closed_cash),
    "G08-AUTH": ("Oturumsuz/yetkisiz/şube dışı erişimler 401/403/404. RLS ve manuel kasa uçları ayrıdır.", auth),
    "G08-MARKET": ("Şube alış kuru değişir, eski onay ve bayat fiyat engellenir.", market_buy),
    "G08-PRICE": ("Eski iki fiyat ve yanlış fark yöntemi reddedilir.", price),
    **{f"G08-RACE[{mode}]": ("Eşzamanlı çağrıda tek satış/alım ve kasa hareketi.",
         lambda db, api, mode=mode: race(db, api, mode)) for mode in ("sale-race", "trade-retry", "purchase-retry")},
    **{f"G08-ROLLBACK[{phase}]": ("Kontrollü hatadan önce ara yazım görünür, kalıcı değişim yok.",
         lambda db, api, phase=phase: rollback(db, api, phase)) for phase in ("stock", "gold", "cash", "cari", "reverse")},
}


def run_case(case):
    with tempfile.TemporaryDirectory(prefix="bkp-gold-trade-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            if case == "G08-MIGRATION[existing]":
                migrate_existing(db)
                return
            db.migrate()
            if case == "G08-MIGRATION[empty]":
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
