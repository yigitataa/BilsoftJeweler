"""Verify printable receipts and synthetic electronic documents on PostgreSQL."""

import argparse
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from postgres_accounts import accounts, new_request, party, settle
from postgres_cash import start
from postgres_commerce_payments import counts, rates, refund, sale_input, tender
from postgres_gold import fixtures
from postgres_pricing import APP_ROLE, Blocked, Cluster, MIGRATION_ROLE, equal, http
from postgres_sales import MANAGER, VIEWER, sales
from postgres_trade_documents import prepare

MIGRATION = "db/migrations/014_trade_documents.sql"
CASES = {
    "T14-MIGRATION[empty]": "001–014 boş veritabanında uygulanır. Beş belge tablosu, RLS ve boş sayaçlar.",
    "T14-MIGRATION[existing]": "013 satış ve cari kartı korunur. Eski müşteri bireysel açılır ve satış fişi okunur.",
    "T14-RECEIPT[25USD@34,1000TRY,650TRY]": "İki satır 2500 TL. Özgün 25 USD = 850 TL, 1000 TL nakit, 650 TL cari ve 250 TL tahsilat.",
    "T14-RECEIPT[supplier,300TRY]": "Dört parçalı 3200 TL alış, 300 TL ödeme, 2900 TL kalan borç. Fişte sıfır hareket.",
    "T14-E-DOC[archive,timeout]": "Taslak ve taraf/tutar sabit. Zaman aşımı sonrası sorguda aynı UUID, eşzamanlı tekrarda tek belge.",
    "T14-E-DOC[invoice,retry]": "Posta kutusu doğrulaması, sağlayıcı reddi ve güvenli tekrar. Test iptali ve sıfır ticari yan etki.",
    "T14-E-DOC[refund]": "İade öncesi 409. Ticari iade sonrası aynı satış iadesi referansı kaydedilir.",
    "T14-E-DOC[disabled]": "Sentetik adaptör kapalı, yazım 409. Ticari hareketler ve yeni belge sayısı aynı.",
    "T14-INCOMING[3200TRY]": "Teslim edilmiş dört parçalı alıma test faturası bağlanır. Yanlış tutar ve mükerrer bağ reddedilir.",
    "T14-AUTH": "401 oturumsuz, 403 şube üyeliğiyle yönetimsiz, 404 şube dışı ve RLS görünürlüğü sıfır.",
}

ISSUER = {"kind": "company", "name": "Sentetik Kuyumcu", "taxId": "0000000000", "taxOffice": "Test",
          "street": "Örnek Sokak 1", "district": "Merkez", "city": "İstanbul", "country": "TR",
          "mailbox": "urn:mail:sender@example.invalid"}
CUSTOMER = {"kind": "individual", "givenName": "Sentetik", "familyName": "Müşteri", "taxId": "00000000000",
            "street": "Örnek Sokak 2", "district": "Merkez", "city": "İstanbul", "country": "TR",
            "mailbox": "urn:mail:receiver@example.invalid"}


def documents(api, path, status=200, data=None, *, subject=MANAGER, branch=1):
    return http(api, f"/api/v1/admin/branches/{branch}/documents/{path}", status,
                method="POST" if data is not None else "GET", body=data,
                headers={"X-Test-Subject": subject} if subject else None)


def sale_setup(db, api):
    rates(db)
    start(api, "5000")
    customer = party(api, "customer")
    data, _ = sale_input(api, [tender("fx", "25", "USD"), tender("cash", "1000")], customer=customer, credit=True)
    sale = sales(api, status=201, data=data)
    return sale, customer


def configure(api, customer, profile=CUSTOMER):
    documents(api, "settings", data={"receipt": {"storeName": "Sentetik Kuyumcu", "paper": "58mm", "fontSize": 11},
                                     "issuer": ISSUER})
    documents(api, f"customers/{customer['id']}", data=profile)


def transaction_receipt(db, api, supplier_case):
    if supplier_case:
        purchase, _, _ = prepare(api)
        payment = settle(api, purchase, "payments", new_request(amount="300.00"))
        before = counts(db)
        fixture = documents(api, f"receipts/entry/{payment['id']}")["receipt"]
        equal("Alış kaydı, kalemler ve ödeme", [purchase["id"], 4, "3200.00", "300.00", "2900.00"],
              [fixture["sourceId"], len(fixture["items"]), fixture["sourceTotal"], fixture["total"], fixture["sourceBalance"]])
    else:
        sale, customer = sale_setup(db, api)
        configure(api, customer)
        payment = settle(api, sale, "collections", new_request(amount="250.00"))
        rates(db, usd="48.00")
        before = counts(db)
        fixture = documents(api, f"receipts/sale/{sale['id']}")
        equal("Şube fiş ayarı", ["Sentetik Kuyumcu", "58mm", 11],
              [fixture["style"][field] for field in ("storeName", "paper", "fontSize")])
        receipt = fixture["receipt"]
        equal("Özgün fiş satırları", ["2500.00", ["1250.00", "1250.00"]], [receipt["total"],
              [item["amount"] for item in receipt["items"]]])
        equal("Özgün döviz, nakit ve cari", [("USD", "25.00", "850.00"),
              ("TRY", "1000.00", "1000.00"), ("TRY", "650.00", "650.00")],
              [(p["unit"], p["quantity"], p["amountTry"]) for p in receipt["payments"]])
        collection = documents(api, f"receipts/entry/{payment['id']}")["receipt"]
        equal("Tahsilat kaydı ve işlem sonrası kaynak borcu",
              ["collection", sale["id"], "250.00", "400.00"], [collection[x] for x in ("kind", "sourceId", "total", "sourceBalance")])
    equal("Önizleme sonrası ticari hareketler aynı", before, counts(db))


def outgoing(db, api, case):
    sale, customer = sale_setup(db, api)
    path = f"sales/{sale['id']}"
    profile = f"customers/{customer['id']}"
    before = counts(db)

    def act(action, status=200, kind=None):
        return documents(api, path, status, {"action": action, "kind": kind})

    if case.endswith("[disabled]"):
        equal("Sağlayıcı kapalı", False, documents(api, path)["testEnabled"])
        equal("Taslak engeli", "provider_disabled", act("draft", 409, "archive")["status"])
        equal("Belge yok", "0", db.sql("SELECT count(*) FROM documents.outgoing"))
        equal("Ticari hareketler aynı", before, counts(db))
        return
    invoice = case.endswith("[invoice,retry]")
    kind = "invoice" if invoice else "archive"
    equal("Eksik şube tarafı", "issuer_required", act("draft", 409, kind)["status"])
    configure(api, customer, CUSTOMER | {"mailbox": None} if invoice else CUSTOMER)
    if invoice:
        equal("e-Fatura etiketi zorunlu", "customer_billing_required", act("draft", 409, kind)["status"])
        documents(api, profile, data=CUSTOMER)
    draft = act("draft", 201, kind)["document"]
    equal("Taslak aynı UUID ile gelir", draft, act("draft", 200, kind)["document"])
    equal("İkinci belge türü reddedildi", "document_exists", act("draft", 409, "archive" if invoice else "invoice")["status"])
    documents(api, profile, data=CUSTOMER | {"givenName": "Değişen"})
    rates(db, usd="41.00")
    equal("Partiler ve satırlar kaydedilmiş", ["Sentetik", "2500.00", "850.00", True],
          [draft["snapshot"]["customer"]["givenName"], draft["snapshot"]["sale"]["total"],
           draft["snapshot"]["sale"]["payments"][0]["amountTry"], draft["test"]])

    first = act("send")["document"]
    if invoice:
        equal("Reddedilen gönderim", ["failed", "test_rejected"], [first["state"], first["errorCode"]])
        equal("Ret ticari hareket eklemez", before, counts(db))
        sent = act("send")["document"]
    elif case.endswith("[archive,timeout]"):
        equal("Zaman aşımı kaydı", ["uncertain", "provider_timeout"], [first["state"], first["errorCode"]])
        equal("Zaman aşımı ticari hareket eklemez", before, counts(db))
        sent = act("status")["document"]
    else:
        sent = first
    equal("Sağlayıcı aynı satış belgesini buldu", ["sent", draft["id"], draft["snapshot"]],
          [sent["state"], sent["id"], sent["snapshot"]])
    with ThreadPoolExecutor(max_workers=2) as threads:
        repeated = list(threads.map(lambda _: act("send")["document"], range(2)))
    equal("Tekrar aynı belge", [sent, sent], repeated)
    equal("Tek yerel ve tek sağlayıcı belgesi", "1|1", db.sql(
        "SELECT (SELECT count(*) FROM documents.outgoing), (SELECT count(*) FROM documents.synthetic_delivery)"))
    equal("Gönderim ve sorgu ticari yazım yapmaz", before, counts(db))
    if invoice:
        cancelled = act("cancel")["document"]
        equal("İptal terminal ve tekrarlanabilir", ["cancelled", cancelled], [cancelled["state"], act("cancel")["document"]])
        equal("İptalde ticari hareketler aynı", before, counts(db))
    if case.endswith("[refund]"):
        equal("Ticari iade önce gelmeli", "refund_required", act("refund", 409)["status"])
        returned = refund(api, sale)
        after_refund = counts(db)
        recorded = act("refund")["document"]
        equal("Belge iadesi ticari iadeye bağlandı", ["refunded", returned["id"]], [recorded["state"], recorded["refundId"]])
        equal("Belge iadesi yeni ticari hareket eklemedi", after_refund, counts(db))


def incoming(db, api):
    purchase, _, _ = prepare(api)
    path = f"purchases/{purchase['id']}"
    before = counts(db)
    data = {"id": str(uuid4()), "number": "TEST-ALIS-11", "issueDate": "2026-12-09", "amount": "3200.00"}
    equal("Tutar uyuşmazlığı", "incoming_total_mismatch", documents(api, path, 409, data | {"amount": "3100.00"})["status"])
    linked = documents(api, path, 201, data)
    equal("Alış referansı ve etiket", [purchase["id"], "3200.00", True],
          [linked["document"][x] for x in ("purchaseId", "amount", "test")])
    equal("Bağ okuma ve tekrar", [linked, linked], [documents(api, path), documents(api, path, data=data)])
    equal("Farklı belge reddedildi", "incoming_already_linked", documents(api, path, 409, data | {"id": str(uuid4())})["status"])
    equal("Bağlama ticari yazım yapmaz", before, counts(db))


def auth(db, api):
    sale, customer = sale_setup(db, api)
    configure(api, customer)
    path = f"sales/{sale['id']}"
    documents(api, path, 201, {"action": "draft", "kind": "archive"})
    documents(api, path, 401, subject=None)
    documents(api, path, 403, subject=VIEWER)
    for resource in (path, f"receipts/sale/{sale['id']}", f"customers/{customer['id']}", "settings"):
        documents(api, resource, 404, subject="fixture-b")
    documents(api, path, 404, {"action": "send"}, subject="fixture-b")
    equal("RLS şube dışı belge görünürlüğü", "0", db.sql("""
        SET pricing.auth_subject = 'fixture-b';
        SET pricing.branch_id = '1';
        SELECT count(*) FROM documents.outgoing;
        """, role=APP_ROLE))


def run(case):
    with tempfile.TemporaryDirectory(prefix="bkp-t14-", dir="/tmp") as folder:
        db = Cluster(folder)
        db.initialize()
        db.start()
        try:
            db.create_database()
            existing = case == "T14-MIGRATION[existing]"
            db.migrate(trade_documents=not existing, cash_count_confirmation=not existing)
            if case == "T14-MIGRATION[empty]":
                equal("RLS ve tablo sayısı", "5|5", db.sql("""
                    SELECT count(*), count(*) FILTER (WHERE relrowsecurity)
                    FROM pg_class WHERE relnamespace = 'documents'::regnamespace AND relkind = 'r'
                    """))
                equal("Boş kayıtlar", "0|0", db.sql(
                    "SELECT (SELECT count(*) FROM documents.outgoing), (SELECT count(*) FROM documents.incoming)"))
                return
            fixtures(db)
            if not case.endswith("[disabled]"):
                db.env["Documents__SyntheticEnabled"] = "true"
            if case.endswith("[archive,timeout]"):
                db.env["Documents__SyntheticScenario"] = "timeout-after-send"
            if case.endswith("[invoice,retry]"):
                db.env["Documents__SyntheticScenario"] = "reject-first"
            with db.api(fixture=True) as (api, _):
                if existing:
                    sale, customer = sale_setup(db, api)
                    original = counts(db)
                    db.file(MIGRATION, MIGRATION_ROLE)
                    equal("013 cari kart korunur", customer, accounts(api, f"/parties/{customer['id']}")["party"])
                    equal("Eski müşteri varsayılanı", "individual", documents(api, f"customers/{customer['id']}")["kind"])
                    equal("Eski satış tutarı", "2500.00", documents(api, f"receipts/sale/{sale['id']}")["receipt"]["total"])
                    equal("013 ticari satırları korunur", original, counts(db))
                elif case.startswith("T14-RECEIPT"):
                    transaction_receipt(db, api, "supplier" in case)
                elif case.startswith("T14-E-DOC"):
                    outgoing(db, api, case)
                elif case.startswith("T14-INCOMING"):
                    incoming(db, api)
                else:
                    auth(db, api)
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
    print(f"{case} | Geçti: Bütün beklenen gözlemler doğrulandı.")
