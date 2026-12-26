"""Task 10 payment, currency, installment, refund and fine-gram PostgreSQL contracts."""

import argparse
from decimal import Decimal
import subprocess
import sys
import tempfile
from uuid import uuid4

from postgres_accounts import inventory, new_request, opening, party, product, receipt, settle, statement
from postgres_cash import call as cash, close, move, movement, start
from postgres_gold import fixtures, gold, input_for, record, withdraw
from postgres_pricing import APP_ROLE, BUSINESS_A, MIGRATION_ROLE, Blocked, Cluster, equal, http
from postgres_sales import CASHIER, MANAGER, VIEWER, queued, sales
from postgres_trade_documents import action, docs, draft_data

MIGRATION = "db/migrations/013_commerce_payments.sql"
CASES = {
    "T13-MIGRATION[empty]": "001–013 boş şemaya uygulanır, yeni tablolar boş ve RLS etkindir.",
    "T13-MIGRATION[existing]": "012 mevcut satış, tedarikçi iadesi ve bakiyeleri 013 sonrası korunur.",
    "T13-FX[100USD@34,40USD@35]": "100 USD alış ve 40 USD satış. Bakiye 60 USD, TL değişimi -2000.",
    "T13-FX[50EUR@37,20EUR@38]": "50 EUR alış ve 20 EUR satış. Bakiye 30 EUR, TL değişimi -1090.",
    "T13-FX[invalid-rate]": "Geçersiz kur 400 ve yazım yok.",
    "T13-FX[missing]": "Eksik yönlü kur 409 ve yazım yok.",
    "T13-FX[90s]": "90 saniyelik kur 409 rate_stale ve yazım yok.",
    "T13-FX[stale]": "120 saniyelik kur 409 ve yazım yok.",
    "T13-FX[sell-insufficient]": "Yetersiz döviz 409 ve TL hareketi yok.",
    "T13-FX[buy-insufficient]": "Yetersiz TL 409 ve döviz hareketi yok.",
    "T13-FX[closed]": "Kapalı kasa 409 ve yazım yok.",
    "T13-FX[rollback]": "TL hareketi döviz yazımından önce görülür, 503 ile ikisi de geri alınır.",
    "T13-AUTH": "Oturumsuz 401, salt okuma 403, yabancı şube 404 ve RLS görünürlüğü sıfır.",
    "T13-SALE[25USD@34,1650TRY]": "2500 TL sepet iki ödeme, 25 USD ve 1650 TL alır. Kur değişse de iade özgün tutarı kullanır.",
    "T13-SALE[overpayment]": "2500.01 TL ödeme 2500 TL sepete alınmaz.",
    "T13-SALE[credit]": "Veresiye açıkça onaylanır. Tahsilat ile kalan borç, özgün karma ödeme ile birlikte iade edilir.",
    "T13-SALE[expiry]": "Önizleme sonrası 90 saniyeyi dolduran kur satışta 409 ve yazım yok.",
    "T13-SALE[rate-change]": "Onaydan önce kur değişirse yeni önizleme gerekir.",
    "T13-SALE[rollback]": "İkinci ödeme satırındaki PostgreSQL hatası satış, stok ve tüm hareketleri geri alır.",
    "T13-REFUND[insufficient-currency]": "Döviz kalmadıysa karma iade hiçbir hareket oluşturmadan 409 döner.",
    "T13-REFUND[insufficient-cash]": "Fiziksel TL kalmadıysa karma iade hiçbir hareket oluşturmadan 409 döner.",
    "T13-REFUND[rollback]": "Döviz iadesindeki ara yazım hatası stok ve kasa ters hareketlerini geri alır.",
    "T13-POS[1000TRY,2%,3]": "1000 TL kart, 20 TL ayrı komisyon, kasa değişimi sıfır. Satış ve iade POS onayı gerektirir.",
    "T13-FINE[cash,2.000000]": "8.900000 has g borç 6.900000, 10100 TL kasa çıkışı, altın sabit.",
    "T13-FINE[gold,2.000000]": "8.900000 has g borç 6.900000, kaynak parti 5 g → 3 g, TL sabit.",
    "T13-FINE[gold-insufficient]": "Kaynak partinin has gramı yetersizse hiçbir hareket yazılmaz.",
    "T13-FINE[race]": "Aynı istek 201/200. İki farklı 5 g ödeme 8.9 g borçta 201/409.",
    "T13-FINE[rollback-cash]": "Son cari satır hatası daha önce yazılmış TL ödemesini geri alır.",
    "T13-FINE[rollback-gold]": "Son cari satır hatası daha önce yazılmış altın çıkışını geri alır.",
}


def payments(api, path, status=200, data=None, *, subject=MANAGER, branch=1):
    return http(api, f"/api/v1/admin/branches/{branch}/payments/{path}", status,
                method="GET" if data is None else "POST", body=data,
                headers={"X-Test-Subject": subject} if subject else None)


def rates(db, age=1, usd="34.00"):
    db.sql(f"""
        INSERT INTO pricing.market_quote (branch_id, symbol, direction, amount, observed_at, received_at)
        SELECT 1, symbol, direction, amount, now() - make_interval(secs => {age}), now()
        FROM (VALUES ('USD_TRY','BUY',{usd}), ('USD_TRY','SELL',35.00),
                     ('EUR_TRY','BUY',37.00), ('EUR_TRY','SELL',38.00)) x(symbol,direction,amount)
        ON CONFLICT (branch_id,symbol,direction) DO UPDATE
        SET amount = EXCLUDED.amount, observed_at = EXCLUDED.observed_at, received_at = EXCLUDED.received_at,
            version = market_quote.version + 1
        """, role=MIGRATION_ROLE)


def counts(db):
    return db.sql("""
        SELECT (SELECT count(*) FROM sales.sale), (SELECT count(*) FROM sales.sale_line),
               (SELECT count(*) FROM sales.payment), (SELECT count(*) FROM sales.refund),
               (SELECT count(*) FROM cash.movement), (SELECT count(*) FROM cash.fx_movement),
               (SELECT count(*) FROM inventory.stock_movement), (SELECT count(*) FROM accounts.entry),
               (SELECT count(*) FROM gold.movement), (SELECT count(*) FROM accounts.fine_settlement)
        """, role=MIGRATION_ROLE)


def snapshot(api):
    day = cash(api)["day"]
    balance = payments(api, "currency")["balances"]
    return [day["expectedCash"], day["cardTotal"], balance["USD"], balance["EUR"],
            sum(piece["available"] for piece in inventory(api)["pieces"])]


def exchange(unit="USD", direction="buy", quantity="25", rate="34.00"):
    return new_request(unit=unit, direction=direction, quantity=quantity, expectedRate=rate)


def fx(db, api, case):
    negative = {
        "invalid-rate": ("invalid_payment", 400, exchange(rate="-1")),
        "missing": ("rate_unavailable", 409, exchange()),
        "90s": ("rate_stale", 409, exchange()),
        "stale": ("rate_stale", 409, exchange()),
        "sell-insufficient": ("insufficient_currency", 409, exchange(direction="sell", rate="35.00")),
        "buy-insufficient": ("insufficient_cash", 409, exchange(quantity="1000")),
        "closed": ("cash_closed", 409, exchange()),
    }
    day = start(api, "5000")
    if case != "missing":
        rates(db, {"stale": 120, "90s": 90}.get(case, 1))
    if case in negative:
        status, code, data = negative[case]
        if case == "closed":
            close(api, day, "5000")
        before = counts(db)
        equal("Açıklayıcı sorun kodu", status, payments(api, "currency", code, data)["status"])
        equal("Kalıcı kayıt sayıları", before, counts(db))
        return
    if case == "rollback":
        before = counts(db)
        fail_at(db, "cash.fx_movement", "EXISTS (SELECT FROM cash.movement WHERE id = NEW.id)")
        payments(api, "currency", 503, exchange())
        equal("Tek işlem geri alındı", before, counts(db))
        equal("Fiziksel kasa ve döviz sabit", ["5000.00", "0.00", "0.00", "0.00", 0], snapshot(api))
        remove_failure(db, "cash.fx_movement")
        payments(api, "currency", 201, exchange())
        return

    usd = "USD" in case
    unit, bought, sold, buy_rate, sell_rate, expected = (
        ("USD", "100", "40", "34.00", "35.00", ["3000.00", "0.00", "60.00", "0.00", 0]) if usd else
        ("EUR", "50", "20", "37.00", "38.00", ["3910.00", "0.00", "0.00", "30.00", 0]))
    data = exchange(unit, "buy", bought, buy_rate)
    first = payments(api, "currency", 201, data)
    second = payments(api, "currency", 201, exchange(unit, "sell", sold, sell_rate))
    rates(db, usd="41.00")
    equal("Tekrar tarihi kur ve kaynak zamanını korur", first, payments(api, "currency", 200, data))
    equal("Farklı miktarla tekrar", "payment_conflict",
          payments(api, "currency", 409, data | {"quantity": "1"})["status"])
    equal("TL/POS/USD/EUR/stok", expected, snapshot(api))
    equal("TL hareketleri ile çift taraflı döviz referansları", sorted([first["id"], second["id"]]),
          sorted(row["reference"] for row in cash(api)["day"]["movements"]))
    equal("Döviz kayıtları özgün kurlarda", [sell_rate, buy_rate],
          [row["rate"] for row in payments(api, "currency")["movements"]])


def tender(method, quantity, unit="TRY", **kwargs):
    return {"method": method, "quantity": quantity, "unit": unit, **kwargs}


def sale_quote(api, tenders, *, total="2500.00", customer=None, credit=False, status=200):
    return sales(api, "/payment-quote", status=status, data={"total": total, "payments": tenders,
                 "customerId": customer["id"] if customer else None, "creditApproved": credit})


def sale_input(api, tenders, *, customer=None, credit=False, amount="1250.00", size=2):
    lines = []
    card = product(api, salePriceTry=amount)
    for _ in range(size):
        piece = inventory(api, "/pieces", 201, data=receipt(card))
        lines.append({"barcode": piece["barcode"], "expectedAmount": amount})
    quote = sale_quote(api, tenders, total=f"{Decimal(amount) * size:.2f}", customer=customer, credit=credit)
    return new_request(lines=lines, payments=tenders, customerId=customer["id"] if customer else None,
                       creditApproved=credit, quoteToken=quote["quoteToken"]), quote


def refund(api, sale, status=201, *, approved=False):
    path = f"/{sale['id']}/refund" + ("?posRefundApproved=true" if approved else "")
    return sales(api, path, status=status, data={}, subject=MANAGER)


def mixed(db, api, mode):
    rates(db)
    day = start(api, "5000")
    tenders = [tender("fx", "25", "USD"), tender("cash", "1650")]
    if mode == "overpayment":
        equal("2500.01 TL", "overpayment", sale_quote(api, [tender("cash", "2500.01")], status=409)["status"])
        equal("Hiçbir hareket yok", "0|0|0|0|0|0|0|0|0|0", counts(db))
        return
    customer = None
    if mode == "credit":
        customer = party(api, "customer")
        tenders[1]["quantity"] = "1000"
        equal("Müşteri seçimi tek başına yeterli değil", "credit_approval_required",
              sale_quote(api, tenders, customer=customer, status=409)["status"])
        equal("Müşteri olmadan onay yetersiz", "credit_approval_required",
              sale_quote(api, tenders, credit=True, status=409)["status"])
    data, _ = sale_input(api, tenders, customer=customer, credit=customer is not None)
    before = counts(db)
    if mode == "expiry":
        rates(db, 90)
        equal("Süresi dolan kur", "rate_stale", sales(api, status=409, data=data)["status"])
        equal("Satış, stok ve ödeme kayıtları aynı", before, counts(db))
        return
    if mode == "rate-change":
        rates(db, usd="33.00")
        equal("Eski önizleme reddedildi", "payment_quote_changed", sales(api, status=409, data=data)["status"])
        equal("Satış gerçekleşmedi", before, counts(db))
        return
    if mode == "sale-rollback":
        fail_at(db, "sales.payment", "NEW.position = 2 AND EXISTS (SELECT FROM cash.fx_movement WHERE sale_id = NEW.sale_id)")
        sales(api, status=503, data=data)
        equal("Ödeme ara hatasında bütün yazımlar geri alındı", before, counts(db))
        equal("TL/POS/USD/EUR/stok", ["5000.00", "0.00", "0.00", "0.00", 2], snapshot(api))
        remove_failure(db, "sales.payment")
    sold = sales(api, status=201, data=data)
    equal("Satış tekrarında aynı referans ve ödeme satırları", sold, sales(api, data=data))
    equal("İki ödeme, özgün ödeme tutarları", [("USD", "25.00", "850.00"), ("TRY", f"{int(tenders[1]['quantity'])}.00", f"{int(tenders[1]['quantity'])}.00")],
          [(row["unit"], row["quantity"], row["amountTry"]) for row in sold["payments"]])
    equal("Ödeme referansı satışa bağlı", sold["id"], payments(api, "currency")["movements"][0]["saleId"])
    equal("Satıştan sonra TL/POS/USD/EUR/stok",
          ["6000.00" if customer else "6650.00", "0.00", "25.00", "0.00", 0], snapshot(api))
    rates(db, usd="48.00")
    if mode == "credit":
        equal("Açık cari borç", "650.00", statement(api, customer)["balanceTry"])
        settle(api, sold, "collections", new_request(amount="250.00"))
    if mode in ("insufficient-currency", "insufficient-cash"):
        if mode == "insufficient-currency":
            payments(api, "currency", 201, exchange(direction="sell", rate="35.00"))
        else:
            move(api, day, movement(kind="cash_out", amount="6000.00"))
        before = counts(db), snapshot(api)
        code = "insufficient_currency" if mode == "insufficient-currency" else "insufficient_cash"
        equal("İade engeli", code, refund(api, sold, 409)["status"])
        equal("İade engelinde hiçbir veri değişmedi", before, (counts(db), snapshot(api)))
        return
    if mode == "refund-rollback":
        fail_at(db, "cash.fx_movement", "NEW.kind = 'refund' AND EXISTS (SELECT FROM cash.movement WHERE kind = 'refund_cash')")
        before = counts(db), snapshot(api)
        refund(api, sold, 503)
        equal("İade ara hatasında geri alma", before, (counts(db), snapshot(api)))
        remove_failure(db, "cash.fx_movement")
    returned = refund(api, sold)
    before = counts(db)
    equal("İade tekrarı özgün kaydı döndürür", returned, refund(api, sold, 200))
    equal("Çift iade hareketi yok", before, counts(db))
    equal("TL/POS/USD/EUR/stok geri yüklendi", ["5000.00", "0.00", "0.00", "0.00", 2], snapshot(api))
    records = payments(api, "currency")["movements"]
    equal("Kur ve TL karşılığı özgün, iade bağı var", ["refund", "34.00", "850.00", returned["id"], records[1]["observedAt"]],
          [records[0][key] for key in ("kind", "rate", "amountTry", "refundId", "observedAt")])
    if customer:
        equal("Tahsil edilmiş nakit iadesi ve kalan cari", ["1250.00", "0.00"],
              [returned["amount"], statement(api, customer)["balanceTry"]])


def pos(db, api):
    start(api)
    rule_data = {"bank": "Sentetik Banka", "minInstallments": 2, "maxInstallments": 6, "percent": "2", "expectedRevision": 0}
    first = payments(api, "pos-rules", 201, rule_data)
    equal("Aynı POS kuralına aynı sonuç", first, payments(api, "pos-rules", 200, rule_data))
    equal("Çakışan aralık", "overlapping_rule",
          payments(api, "pos-rules", 409, rule_data | {"minInstallments": 3})["status"])
    tender_line = tender("card", "1000.00", bank=first["bank"], installments=3)
    data, preview = sale_input(api, [tender_line], amount="1000.00", size=1)
    equal("Önizlemede kart/taksit/komisyon/toplam", ["1000.00", 3, "20.00", "1000.00"],
          [preview["payments"][0]["amountTry"], preview["payments"][0]["installments"],
           preview["payments"][0]["commission"], preview["total"]])
    equal("POS onayı eksik", "pos_approval_required", sales(api, status=409, data=data)["status"])
    sold = sales(api, status=201, data=data | {"posApproved": True})
    equal("Fiziksel kasa/POS", ["2000.00", "1000.00", "0.00", "0.00", 0], snapshot(api))
    equal("Sabit kural ve POS sonucu", [first["id"], "20.00", "approved"],
          [sold["payments"][0]["rule"]["id"], sold["payments"][0]["commission"], sold["payments"][0]["posResult"]])
    payments(api, "pos-rules", 201, rule_data | {"percent": "4", "expectedRevision": 1})
    equal("Kural değişikliği özgün satırı etkilemedi", sold, sales(api, f"/{sold['id']}", subject=MANAGER)["sale"])
    before = counts(db), snapshot(api)
    equal("POS iade onayı eksik", "pos_refund_required", refund(api, sold, 409)["status"])
    equal("POS iade engeli atomik", before, (counts(db), snapshot(api)))
    result = refund(api, sold, approved=True)
    equal("POS iade hareketi özgün satışa bağlı", [sold["id"], "1000.00"], [
        row[key] for row in cash(api)["day"]["movements"] if row["id"] == result["cardMovementId"] for key in ("reference", "amount")])
    equal("Fiziksel kasa sabit, POS sıfır, stok geri", ["2000.00", "0.00", "0.00", "0.00", 1], snapshot(api))


def fine(db, api, mode):
    start(api, "13000")
    db.seed_rate()
    supplier = party(api, "supplier")
    source = opening(api, supplier, data=new_request(unit="FINE_GRAM", direction="debit", amount="8.900000"))
    opening(api, supplier, data=new_request(unit="TRY", direction="debit", amount="100.00"))
    use_gold = mode in ("gold", "gold-insufficient", "rollback-gold")
    lot = None
    if use_gold:
        data = input_for(party(api, "customer"))
        data["weighing"].update(physicalGrams="5.000", metalGrams="5.000", fineness=1000)
        lot = record(api, data)

    request = new_request(partyId=supplier["id"], sourceId=source["id"], amount="2.000000", method="gold" if use_gold else "cash",
                          **({"lotId": lot["id"]} if use_gold else {"expectedRate": "5050.00"}))
    if mode == "race":
        move(api, cash(api)["day"], movement(amount="50000.00"))
        both = queued(db, lambda: payments(api, "fine-settlements", None, request),
                      lambda: payments(api, "fine-settlements", None, request))
        equal("Eşzamanlı aynı anahtar", [200, 201], sorted(row[0] for row in both))
        first = request | new_request(amount="5.000000")
        second = request | new_request(amount="5.000000")
        both = queued(db, lambda: payments(api, "fine-settlements", None, first),
                      lambda: payments(api, "fine-settlements", None, second))
        equal("Eşzamanlı farklı anahtar", [201, 409], sorted(row[0] for row in both))
        equal("Borç yalnız 7 g azaldı", "1.900000", statement(api, supplier)["balanceFineGrams"])
        equal("Tekrarlar dahil toplam iki has gram ödemesi", "2", db.sql("SELECT count(*) FROM accounts.fine_settlement"))
        return

    before = counts(db), snapshot(api), gold(api)["balanceFineGrams"], statement(api, supplier)["balanceFineGrams"]
    if mode == "gold-insufficient":
        equal("Partide 5 g, istek 6 g", "insufficient_gold",
              payments(api, "fine-settlements", 409, request | {"amount": "6.000000"})["status"])
        equal("Bakiyeler değişmedi", before, (counts(db), snapshot(api), gold(api)["balanceFineGrams"],
                                             statement(api, supplier)["balanceFineGrams"]))
        return
    if mode.startswith("rollback"):
        ledger = "gold.movement" if use_gold else "cash.movement"
        fail_at(db, "accounts.entry", f"NEW.kind = 'fine_settlement' AND EXISTS (SELECT FROM {ledger} WHERE id = NEW.id)")
        payments(api, "fine-settlements", 503, request)
        equal("Cari ara hatasında geri alma", before, (counts(db), snapshot(api), gold(api)["balanceFineGrams"],
                                                   statement(api, supplier)["balanceFineGrams"]))
        remove_failure(db, "accounts.entry")
    paid = payments(api, "fine-settlements", 201, request)
    equal("Kaynak ve ödeme kimliği aynı tekrar", paid, payments(api, "fine-settlements", 200, request))
    ledger = statement(api, supplier)
    equal("Has gram ve TL bağımsız", ["6.900000", "100.00"], [ledger["balanceFineGrams"], ledger["balanceTry"]])
    entry = ledger["entries"][-1]
    equal("Ekstre kaynağı, ödeme hareketi, birim ve parti", [source["id"], paid["id"],
          "FINE_GRAM" if use_gold else "TRY", lot["id"] if use_gold else None],
          [entry["sourceId"], entry["payment"]["movementId"], entry["payment"]["unit"], entry["payment"]["lotId"]])
    equal("TL ve altın etkisi", ["12200.00", "3.000000"] if use_gold else ["2900.00", "0.000000"],
          [snapshot(api)[0], gold(api)["balanceFineGrams"]])
    if use_gold:
        equal("Parti elde kalanı", "3.000000", gold(api)["lots"][0]["remainingFineGrams"])
        withdrawal = withdraw(api, lot, new_request(reason="Sentetik kalan"))
        equal("Sonraki çıkış yalnız kalan partiyi tüketir", ["3.000000", "0.000000"],
              [withdrawal["fineGrams"], gold(api)["balanceFineGrams"]])


def auth(db, api):
    payments(api, "currency", 401, subject=None)
    payments(api, "currency", 403, exchange(), subject=VIEWER)
    payments(api, "currency", 404, branch=2)
    payments(api, "pos-rules", 403, {"bank": "Sentetik Banka", "minInstallments": 1, "maxInstallments": 2,
                                    "percent": "2", "expectedRevision": 0}, subject=CASHIER)
    payments(api, "fine-settlements", 403,
             new_request(partyId=str(uuid4()), sourceId=str(uuid4()),
                         method="cash", expectedRate="5050", amount="1"), subject=VIEWER)
    start(api, "5000")
    rates(db)
    payments(api, "currency", 201, exchange())
    equal("Başka işletmenin RLS görünürlüğü", "0", db.sql("""
        SET pricing.auth_subject = 'fixture-b'; SET pricing.branch_id = '1';
        SELECT count(*) FROM cash.fx_movement
        """, role=APP_ROLE).splitlines()[-1])


def fail_at(db, table, condition):
    db.sql(f"""
        CREATE FUNCTION public.reject_ordinal() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF {condition} THEN RAISE EXCEPTION 'sentetik ara yazım hatası'; END IF;
            RETURN NEW;
        END $$;
        CREATE TRIGGER fail_ordinal BEFORE INSERT ON {table} FOR EACH ROW EXECUTE FUNCTION public.reject_ordinal();
        """, role=MIGRATION_ROLE)


def remove_failure(db, table):
    db.sql(f"DROP TRIGGER fail_ordinal ON {table}; DROP FUNCTION public.reject_ordinal()", role=MIGRATION_ROLE)


def empty_schema(db):
    equal("013 tabloları RLS etkin", "accounts.fine_settlement,cash.fx_movement,sales.payment,sales.pos_rule", db.sql("""
        SELECT string_agg(n.nspname || '.' || c.relname, ',' ORDER BY n.nspname, c.relname)
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relrowsecurity AND c.relname IN ('fine_settlement', 'fx_movement', 'payment', 'pos_rule')
        """))
    equal("013 temiz ticari tablolar", "0|0|0|0|0|0|0|0|0|0", counts(db))


def existing(db, api):
    day = start(api)
    supplier = party(api, "supplier")
    card = product(api)
    doc = docs(api, status=201, data=draft_data(card, supplier))
    delivered = action(api, action(api, doc, "approve"), "receive")
    docs(api, f"/{doc['id']}/lines/{delivered['lines'][0]['id']}/return", status=201, data={})
    sale_id = uuid4()
    barcode = delivered["lines"][1]["barcode"]
    db.sql(f"""
        BEGIN;
        INSERT INTO cash.movement (branch_id, day_id, id, kind, amount, reason, operation_reference, actor_subject, occurred_at)
        VALUES (1, '{day['id']}', '{sale_id}', 'sale_cash', 1250, 'Sentetik 012 satış', '{sale_id}', '{MANAGER}', now());
        INSERT INTO sales.sale (branch_id, id, request_id, actor_subject, day_id, occurred_at, cash_amount, cash_movement_id)
        VALUES (1, '{sale_id}', gen_random_uuid(), '{MANAGER}', '{day['id']}', now(), 1250, '{sale_id}');
        INSERT INTO sales.sale_line SELECT 1, '{sale_id}', id, 'Sentetik 012 parça', 1250 FROM inventory.piece WHERE barcode = '{barcode}';
        UPDATE inventory.piece SET active_sale_id = '{sale_id}' WHERE barcode = '{barcode}';
        INSERT INTO inventory.stock_movement (branch_id, piece_id, sale_id, kind, actor_subject)
        SELECT 1, id, '{sale_id}', 'sold', '{MANAGER}' FROM inventory.piece WHERE barcode = '{barcode}';
        COMMIT;
        """, role=MIGRATION_ROLE)
    db.file(MIGRATION, MIGRATION_ROLE)
    details = sales(api, f"/{sale_id}", subject=MANAGER)
    equal("012 satış referansı, TL ve barkod", [str(sale_id), "1250.00", barcode],
          [details["sale"][key] for key in ("id", "cashAmount", "barcode")])
    equal("012 tedarikçi iadesi korundu", ["2400.00", "supplier_return"],
          [statement(api, supplier)["balanceTry"], statement(api, supplier)["entries"][-1]["kind"]])
    refund(api, details["sale"])
    equal("Eski iade sonrası TL/POS/USD/EUR/stok", ["2000.00", "0.00", "0.00", "0.00", 3], snapshot(api))


def run(case):
    with tempfile.TemporaryDirectory(prefix="bkp-10-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            db.migrate(commerce_payments=case != "T13-MIGRATION[existing]")
            if case == "T13-MIGRATION[empty]":
                return empty_schema(db)
            fixtures(db)
            db.sql(f"SELECT access_admin.bootstrap_business_admin('{BUSINESS_A}', '{MANAGER}')", role=MIGRATION_ROLE)
            with db.api(fixture=True) as (api, _):
                mode = case.split("[", 1)[-1][:-1]
                if case == "T13-MIGRATION[existing]":
                    return existing(db, api)
                if case == "T13-AUTH":
                    return auth(db, api)
                if case.startswith("T13-FX"):
                    return fx(db, api, mode)
                if case.startswith("T13-POS"):
                    return pos(db, api)
                if case.startswith("T13-FINE"):
                    return fine(db, api, mode.split(",")[0])
                if mode == "rollback":
                    mode = "refund-rollback" if case.startswith("T13-REFUND") else "sale-rollback"
                return mixed(db, api, mode)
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
