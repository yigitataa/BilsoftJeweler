"""Reconcile management reports with their PostgreSQL transaction sources."""

import argparse
import subprocess
import sys
import tempfile
from urllib.parse import urlencode

from postgres_accounts import buy, new_request, opening, party, product, settle
from postgres_cash import close, move, movement, reopen, start
from postgres_commerce_payments import payments, rates, refund as payment_refund, sale_quote, tender
from postgres_gold import fixtures
from postgres_pricing import APP_ROLE, BUSINESS_A, Blocked, Cluster, MIGRATION_ROLE, equal, http
from postgres_sales import MANAGER, refund, sales
from postgres_trade_documents import basket, prepare

KINDS = ("sales", "purchases", "stock", "cash", "accounts")
CASES = {
    "T16-PERIOD[2026-11,2026-12]": "İstanbul ay ve yıl sınırları içinde satış ve sonraki ay iadesi ayrı görünür.",
    "T16-PERIOD[20:59:59Z,21:00:00Z]": "İstanbul gece yarısında özet ve rapor iş günü tam sınırda değişir.",
    "T16-REFUND[next-day]": "Dünkü satış ve bugünkü iade farklı dönemlere yazılır ve aynı satışa açılır.",
    "T16-RECONCILE[3200TRY,2500TRY]": "Dört parça, iki satırlı tek satış, tam iade ve tüm kaynak referansları.",
    "T16-SALE[25USD@34,1650TRY]": "Karma ödeme tek satış sayılır. Kayıtlı kurla özgün tahsilat ve iade.",
    "T16-SALE[2cash,2POS]": "Dört ödeme bileşeninde kasa ve POS hareketleri birer kez, komisyon kayıtlı toplamıyla görünür.",
    "T16-EMPTY[2026-11-01,2026-11-07]": "Beş boş rapor, hatalı filtre 400 ve depo hatası 503.",
    "T16-AUTH[branch-2]": "Beş rapor ve özet için oturumsuz 401, yabancı şube 404 ve hareket tablosunda RLS.",
    "T16-CASH[1990TRY,300POS]": "015 fark onayı, yeniden açılış, son sayım, önceki kapanış ve POS ayrı korunur.",
    "T16-ACCOUNTS[customer,supplier]": "Müşteri ile tedarikçi, TL ile has gram ve dönem devirleri ayrı hesaplanır.",
    "T16-DOCS[draft,uncertain,failed,sent]": "Bekleyen ve hatalı belgeler doğru satışa bağlı, gönderilmiş belge listede yok.",
}


def read(api, suffix, status=200, *, branch=1, subject=MANAGER, **query):
    return http(api, f"/api/v1/admin/branches/{branch}/{suffix}?{urlencode(query)}", status,
                headers={"X-Test-Subject": subject} if subject else None)


def summary(api, **options):
    return read(api, "store-day", **options)


def report(api, kind, **options):
    return read(api, f"reports/{kind}", **options)


def take(data, *keys):
    return [data[key] for key in keys]


def checkout(api, lines, **options):
    return sales(api, status=201, data=basket(lines[:2], **options))


def test_period(api, clock, month_end):
    prior, after = ("2026-11-30", "2026-12-01") if month_end else ("2026-12-09", "2026-12-10")
    clock.write_text(f"{prior}T20:59:59Z")
    purchase, day, _ = prepare(api)
    sale = checkout(api, purchase["lines"], cashAmount="2500.00")
    equal("Gece yarısından bir saniye önce", [prior, "2500.00"], take(summary(api), "businessDate", "netSales"))
    close(api, day, "4500")
    clock.write_text(f"{prior}T21:00:00Z")
    equal("Tam gece yarısında yeni gün", [after, "0.00"], take(summary(api), "businessDate", "netSales"))
    start(api, "2500")
    returned = refund(api, sale)
    previous = report(api, "sales", period="monthly" if month_end else "daily", **{"from": prior})
    current = report(api, "sales", period="monthly" if month_end else "daily", **{"from": after})
    equal("Satış ve iade kendi dönemlerinde", ["2500.00", "-2500.00", "sale", "refund", sale["id"], returned["id"]],
          [previous["data"]["netSales"], current["data"]["netSales"], previous["data"]["rows"][0]["kind"],
           *take(current["data"]["rows"][0], "kind", "recordId", "id")])
    equal("İade tarihindeki kaynak satış açılır", sale["id"], sales(api, f"/{sale['id']}", subject=MANAGER)["sale"]["id"])
    stock = report(api, "stock", **{"from": prior})["data"]
    equal("Bugünkü satılabilir 4, önceki dönemde 4 giriş ve 2 çıkış", [4, ["received"] * 4 + ["sold"] * 2],
          [stock["current"]["count"], sorted(row["kind"] for row in stock["movements"])])
    if month_end:
        equal("Aylık dönemin başlangıç ve bitişi", ["2026-11-01", prior, after, "2026-12-31"],
              [*take(previous, "from", "to"), *take(current, "from", "to")])
        yearly = report(api, "sales", period="yearly", **{"from": prior})
        custom = report(api, "sales", period="custom", **{"from": prior, "to": after})
        equal("Yıllık ve özel dönem iki işlemi birlikte okur", ["2026-01-01", "2026-12-31", "0.00", 2, "0.00", 2],
              [*take(yearly, "from", "to"), yearly["data"]["netSales"], len(yearly["data"]["rows"]),
               custom["data"]["netSales"], len(custom["data"]["rows"])])


def reconcile(api):
    purchase, day, supplier = prepare(api)
    sale = checkout(api, purchase["lines"], cashAmount="2500.00")
    first = summary(api)
    equal("Satış anı tek başlık ve iki satır", [{"count": 1, "amount": "2500.00", "lineCount": 2}, 2, "4500.00", "3200.00"],
          [first["sales"], first["availableCount"], first["cash"]["expectedCash"], first["outstanding"]["supplierTry"]])
    returned = refund(api, sale)
    final = summary(api)
    equal("İade sonrası mutabakat", ["2500.00", "2500.00", "0.00", 4, "2000.00", "3200.00"],
          [final["sales"]["amount"], final["refunds"]["amount"], final["netSales"], final["availableCount"],
           final["cash"]["expectedCash"], final["outstanding"]["supplierTry"]])
    sale_report = report(api, "sales")["data"]
    equal("Satış ve iade kaynak kimlikleri", {"sale": sale["id"], "refund": returned["id"]},
          {row["kind"]: row["id"] for row in sale_report["rows"]})
    purchase_report = report(api, "purchases")["data"]
    equal("Vadeli alım başlığı ve dört satır", ["3200.00", 4, purchase["id"], supplier["id"]],
          [purchase_report["netPurchases"], *take(purchase_report["rows"][0], "lineCount", "recordId", "supplierId")])
    account_report = report(api, "accounts", party="supplier")["data"]
    equal("Cari kaynak aynı alış belgesi", ["3200.00", purchase["id"]],
          [account_report["balances"][0]["closing"], account_report["movements"][0]["purchaseId"]])
    equal("Kasa kaynağı ve hareketler", [day["id"], {"sale_cash": "2500.00", "refund_cash": "-2500.00"}],
          [report(api, "cash")["data"]["days"][0]["day"]["id"],
           {row["kind"]: row["change"] for row in report(api, "cash")["data"]["movements"]}])
    equal("Satılabilir parçaların barkodları", sorted(row["barcode"] for row in purchase["lines"]),
          [row["barcode"] for row in report(api, "stock")["data"]["available"]])


def mixed(db, api):
    rates(db)
    purchase, _, _ = prepare(api)
    tenders = [tender("fx", "25", "USD"), tender("cash", "1650")]
    quote = sale_quote(api, tenders)
    sale = checkout(api, purchase["lines"], payments=tenders, quoteToken=quote["quoteToken"])
    rates(db, usd="40.00")
    payment_refund(api, sale)
    sale_report = report(api, "sales")["data"]
    equal("Karma ödeme iki satırı bir kez sayar",
          [{"count": 1, "lineCount": 2, "amount": "2500.00"}] * 2 + ["0.00"], take(sale_report, "sales", "refunds", "netSales"))
    payment = report(api, "cash")["data"]
    foreign = sorted((row for row in payment["movements"] if row["unit"] == "USD"), key=lambda row: row["kind"])
    equal("Kur güncellense de iade özgün kayıtla", [["-25.00", "850.00", "34.00"], ["25.00", "850.00", "34.00"]],
          [take(row, "change", "amountTry", "rate") for row in foreign])
    equal("Fiziksel TL, POS, USD, EUR, has gram ayrı", ["2000.00", "0.00", "0.00", "0.00", "0.000000"],
          [*take(payment["days"][0]["day"], "expectedCash", "cardTotal"), *(row["closing"] for row in payment["balances"])])


def split_tl(api):
    purchase, _, _ = prepare(api)
    rule = payments(api, "pos-rules", 201, {"bank": "Sentetik Banka", "minInstallments": 2,
                                           "maxInstallments": 6, "percent": "2", "expectedRevision": 0})
    tenders = [tender("cash", "400"), tender("cash", "600"),
               tender("card", "1000", bank=rule["bank"], installments=3),
               tender("card", "500", bank=rule["bank"], installments=2)]
    quote = sale_quote(api, tenders)
    sale = checkout(api, purchase["lines"], payments=tenders, quoteToken=quote["quoteToken"], posApproved=True)
    data = report(api, "cash")["data"]
    rows = {row["unit"]: row for row in data["movements"]}
    equal("Dört bileşenden iki gerçek kasa hareketi", [4, 2, "1000.00", "1500.00", "30.00", [2, 3]],
          [len(sale["payments"]), len(data["movements"]), *take(data, "cashChange", "posChange"),
           *take(rows["POS"], "commission", "installments")])
    equal("Ödeme kalemleri satış ve gün toplamını çoğaltmaz", ["2500.00", "3000.00", "1500.00"],
          [report(api, "sales")["data"]["netSales"], *take(data["days"][0]["day"], "expectedCash", "cardTotal")])


def empty(db, api):
    for kind, list_key in zip(KINDS, ("rows", "rows", "movements", "movements", "movements")):
        data = report(api, kind, period="custom", **{"from": "2026-11-01", "to": "2026-11-07"})["data"]
        equal(f"{kind} boş dönem", [], data[list_key])
    report(api, "sales", status=400, period="custom", **{"from": "2026-11-08", "to": "2026-11-07"})
    report(api, "sales", status=400, period="daily", **{"from": "2026-02-30"})
    report(api, "sales", status=400, party="supplier")
    # A missing read privilege is a data loading failure, distinct from an empty result.
    db.sql("REVOKE SELECT ON inventory.stock_movement FROM bilsoft_app", role=MIGRATION_ROLE)
    report(api, "stock", status=503)


def authorization(db, api):
    prepare(api)
    for kind in KINDS:
        report(api, kind, subject=None, status=401)
        report(api, kind, branch=2, status=404)
    summary(api, branch=2, status=404)
    equal("Başka şubenin stok hareketi RLS ile görünmez", "0", db.sql("""
        SET pricing.auth_subject = 'fixture-b';
        SET pricing.branch_id = '1';
        SELECT count(*) FROM inventory.stock_movement;
        """, role=APP_ROLE))
    equal("Yetkili şubede gerçek dört hareket", 4, len(report(api, "stock")["data"]["movements"]))


def cash_closures(api):
    day = start(api)
    card = move(api, day, movement("card_in", "300"))
    equal("Özetin son kasa hareketi kendi kaydına bağlı", ["cash_movement", day["id"], card["id"]],
          take(summary(api)["recent"][0], "kind", "dayId", "movementId"))
    challenge = close(api, day, "1990", 409)
    close(api, day, "1990", confirmation=challenge["confirmation"])
    current = report(api, "cash")["data"]["days"][0]
    equal("İlk kapanış", ["2000.00", "1990.00", "-10.00", "300.00", False],
          take(current["day"], "expectedCash", "countedCash", "difference", "cardTotal", "isOpen"))
    reopened = reopen(api, day)
    current = report(api, "cash")["data"]["days"][0]
    equal("015 yeniden açılış bekleneni korur", ["2000.00", None, None, "300.00", True, 1],
          take(current["day"], "expectedCash", "countedCash", "difference", "cardTotal", "isOpen", "reopenCount"))
    move(api, reopened, movement(amount="100"))
    close(api, reopened, "2100")
    current = report(api, "cash")["data"]["days"][0]
    equal("Güncel kapanış ve önceki sayım", ["2100.00", "2100.00", "0.00", "1990.00", "-10.00", "300.00"],
          [*take(current["day"], "expectedCash", "countedCash", "difference"),
           *take(current["reopenings"][0], "countedCash", "difference", "cardTotal")])


def account_balances(api, clock):
    clock.write_text("2026-12-08T16:00:00Z")
    purchase, day, supplier = prepare(api)
    customer = party(api, "customer")
    credit = party(api, "customer")
    opening(api, credit, data=new_request(unit="TRY", amount="25.00", direction="credit"))
    opening(api, supplier, data=new_request(unit="FINE_GRAM", amount="2.312500", direction="debit"))
    sale = checkout(api, purchase["lines"], cashAmount="0", customerId=customer["id"])
    close(api, day, "2000")
    clock.write_text("2026-12-09T16:00:00Z")
    start(api)
    settlement = settle(api, sale, "collections", new_request(amount="500.00"))
    current = summary(api)
    equal("Müşteri kredi bakiyesi başka müşterinin borcunu götürmez", ["2000.00", "3200.00", "0.000000", "2.312500"],
          take(current["outstanding"], "customerTry", "supplierTry", "customerFine", "supplierFine"))
    result = report(api, "accounts", party="customer")["data"]
    balance = next(row for row in result["balances"] if row["partyId"] == customer["id"])
    equal("Müşteri devri, tahsilat ve kasa kaynakları", ["2500.00", "0.00", "500.00", "2000.00", settlement["id"], sale["id"]],
          [*take(balance, "opening", "debit", "credit", "closing"),
           *take(result["movements"][0], "cashMovementId", "saleId")])


def documents(db, api):
    purchase, _, _ = prepare(api)
    card = product(api, sku="REPORT-DOCS")
    supplier = party(api, "supplier")
    more = [buy(api, supplier, card) for _ in range(4)]
    lines = purchase["lines"] + more
    document_sales = [checkout(api, lines[offset:offset + 2], cashAmount="2500.00") for offset in range(0, 8, 2)]
    states = ["draft", "uncertain", "failed", "sent"]
    # Provider state transitions are covered by T14. Seed the persisted report inputs here.
    for sale, state in zip(document_sales, states):
        db.sql(f"""
            INSERT INTO documents.outgoing (branch_id, sale_id, id, kind, state, snapshot, created_at, updated_at, provider_number)
            VALUES (1, '{sale["id"]}', gen_random_uuid(), 'archive', '{state}', '{{}}', now(), now(),
                    {"'SYNTHETIC-1'" if state == "sent" else "NULL"});
            """, role=MIGRATION_ROLE)
    equal("Üç durum ve her biri asıl satışa bağlı", dict(zip(states[:3], [sale["id"] for sale in document_sales])),
          {row["state"]: row["saleId"] for row in summary(api)["pendingDocuments"]})


def run(case):
    with tempfile.TemporaryDirectory(prefix="bkp-report-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            db.migrate()
            fixtures(db)
            if case == "T16-SALE[2cash,2POS]":
                db.sql(f"SELECT access_admin.bootstrap_business_admin('{BUSINESS_A}', '{MANAGER}')", role=MIGRATION_ROLE)
            clock = db.directory / "cash-clock"
            if case.startswith(("T16-PERIOD", "T16-REFUND", "T16-ACCOUNTS")):
                clock.write_text("2026-12-09T16:00:00Z")
                db.env["CashFixture__ClockFile"] = str(clock)
            with db.api(fixture=True) as (api, _):
                if case.startswith(("T16-PERIOD", "T16-REFUND")):
                    test_period(api, clock, "2026-11" in case)
                elif case.startswith("T16-RECONCILE"):
                    reconcile(api)
                elif case == "T16-SALE[2cash,2POS]":
                    split_tl(api)
                elif case.startswith("T16-SALE"):
                    mixed(db, api)
                elif case.startswith("T16-EMPTY"):
                    empty(db, api)
                elif case.startswith("T16-AUTH"):
                    authorization(db, api)
                elif case.startswith("T16-CASH"):
                    cash_closures(api)
                elif case.startswith("T16-ACCOUNTS"):
                    account_balances(api, clock)
                else:
                    documents(db, api)
        finally:
            db.control("stop", check=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    args = parser.parse_args()
    print(f"{args.case} | Beklenen: {CASES[args.case]}", flush=True)
    try:
        run(args.case)
    except Blocked as error:
        print(f"Bloke: {error}", file=sys.stderr)
        sys.exit(77)
    except (AssertionError, subprocess.CalledProcessError) as error:
        print(f"Kaldı: {error}", file=sys.stderr)
        sys.exit(1)
