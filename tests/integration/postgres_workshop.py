"""Verify customer jobs and scrap conversion against isolated PostgreSQL and the API."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from subprocess import CalledProcessError
import sys
import tempfile
from threading import Barrier
from uuid import uuid4

from postgres_accounts import party, statement
from postgres_cash import call as cash, start
from postgres_gold import fixtures, gold, input_for, record, snapshot
from postgres_inventory import product
from postgres_pricing import APP_ROLE, Blocked, Cluster, MIGRATION_ROLE, equal, http
from postgres_reports import report
from postgres_sales import CASHIER, MANAGER, VIEWER

MIGRATION = "db/migrations/017_workshop.sql"


def request(api, path="", status=200, *, data=None, branch=1, subject=MANAGER, area="workshop"):
    return http(api, f"/api/v1/admin/branches/{branch}/{area}{path}", status,
                headers={"X-Test-Subject": subject} if subject else None,
                method="GET" if data is None else "POST", body=data)


def job_data(customer, kind, **fields):
    return {"requestId": str(uuid4()), "kind": kind, "customerId": customer["id"], "quantity": 1,
            "description": f"Sentetik {kind}", "holder": None if kind == "order" else "Sentetik teslim alan", **fields}


def new_event(action, holder=None, expected=None):
    return {"requestId": str(uuid4()), "action": action, "holder": holder, "expectedCash": expected,
            "note": "Sentetik işlem açıklaması"}


def change(api, job, action, *, status=201, holder=None, expected=None, data=None, **kwargs):
    return request(api, f"/jobs/{job['id']}/events", status, data=data or new_event(action, holder, expected), **kwargs)


def durable(db):
    return db.sql("""
        SELECT (SELECT count(*) FROM workshop.job), (SELECT count(*) FROM workshop.job_event),
               (SELECT count(*) FROM workshop.payment), (SELECT count(*) FROM cash.movement),
               (SELECT count(*) FROM workshop.conversion), (SELECT count(*) FROM workshop.conversion_return),
               (SELECT count(*) FROM gold.movement), (SELECT count(*) FROM inventory.piece),
               (SELECT count(*) FROM workshop.conversion_piece)
        """)


def custody(db, api):
    customer = party(api, "customer")
    start(api)
    before = [0, "0.000000", 0, 0, "2000.00", 0, "0.00", "0.000000"]
    payload = job_data(customer, "custody", physicalGrams="3.250", metalGrams="3.000", fineness=585, note="Sentetik kolye")
    job = request(api, "/jobs", 201, data=payload)
    equal("Kabulü tekrar gönder", job["id"], request(api, "/jobs", 200, data=payload)["id"])
    equal("Kabul fişinde ürün, fiziksel ve metal ağırlık", ["Sentetik custody", "3.250", "3.000"],
          custody_receipt(api, "acceptance", job["id"]))
    snapshot(api, customer, before)
    delivered = change(api, job, "delivered", holder="Sentetik müşteri")
    event = delivered["history"][-1]
    equal("Teslim fişinin kaynağı asıl emanet", job["id"],
          request(api, f"/receipts/custody_delivery/{event['id']}", area="documents")["receipt"]["sourceId"])
    equal("Ayrı teslim aktörü, teslim alan ve açıklama", [MANAGER, "Sentetik müşteri", "Sentetik işlem açıklaması"],
          [event["actor"], event["holder"], event["note"]])
    equal("İkinci fiziksel teslim", "invalid_transition", change(api, job, "delivered", status=409, holder="Sentetik müşteri")["status"])
    snapshot(api, customer, before)
    equal("Kalıcı kabul ve teslim", "1|2|0|0|0|0|0|0|0", durable(db))


def custody_receipt(api, kind, event_id):
    receipt = request(api, f"/receipts/custody_{kind}/{event_id}", area="documents")["receipt"]
    return [receipt["items"][0]["description"], receipt["custody"]["physicalGrams"], receipt["custody"]["metalGrams"]]


def repair(db, api, charge):
    customer = party(api, "customer")
    if charge != "0.00":
        start(api)
    job = request(api, "/jobs", 201, data=job_data(customer, "repair", amount=charge))
    equal("Kabulden doğrudan hazır durumuna geçilemez", "invalid_transition",
          change(api, job, "ready", status=409, holder="Tezgâh")["status"])
    sent = change(api, job, "sent", holder="Sentetik usta")
    equal("Atölyedeki sorumlu", "Sentetik usta", sent["holder"])
    change(api, job, "ready", holder="Tezgâh")
    actions = ["accepted", "sent", "ready"]
    if charge != "0.00":
        equal("Bedel değişince tahsilat reddedilir", "cash_amount_changed",
              change(api, job, "collected", status=409, expected="349.99")["status"])
        equal("Ödenmeden teslim reddedilir", "invalid_transition",
              change(api, job, "delivered", status=409, holder="Müşteri")["status"])
        data = new_event("collected", expected=charge)
        paid = change(api, job, "collected", data=data)
        equal("Aynı tahsilat isteği kasa yazımını tekrarlamaz", paid["payments"],
              change(api, job, "collected", status=200, data=data)["payments"])
        actions.append("collected")
    delivered = change(api, job, "delivered", holder="Müşteri")
    actions.append("delivered")
    equal("Teslim edilen tamir geçmişte bulunur", ["delivered", actions],
          [delivered["status"], [event["action"] for event in request(api)["jobs"][0]["history"]]])
    movements = cash(api)["day"]
    equal("Tamir için kasa ve kaynak", [] if charge == "0.00" else [("repair_fee", charge, job["id"])],
          [(item["kind"], item["amount"], item["reference"]) for item in movements["movements"]] if movements else [])
    equal("TL kasa", None if charge == "0.00" else "2350.00", movements["expectedCash"] if movements else None)


def order(db, api, cancelled=False):
    customer = party(api, "customer")
    start(api)
    payload = job_data(customer, "order", amount="2500.00", deposit="500.00", targetDate="2026-12-20")
    job = request(api, "/jobs", 201, data=payload)
    request(api, "/jobs", data=payload)
    equal("Sipariş kaporası ve kalan", ["500.00", "2000.00"], [job["collected"], job["remaining"]])
    equal("Müşteri detayında kalan", "2000.00", request(api, f"/customers/{customer['id']}")[0]["remaining"])
    if cancelled:
        data = new_event("cancelled", expected="500.00")
        end = change(api, job, "cancelled", data=data)
        change(api, job, "cancelled", status=200, data=data)
        equal("İade kaynak tahsilatla bağlı", end["payments"][0]["id"], end["payments"][1]["sourceId"])
        kinds, total, net, state = ["order_deposit_refund", "order_deposit"], "2000.00", "0.00", "cancelled"
    else:
        change(api, job, "ready")
        data = new_event("delivered", expected="2000.00")
        end = change(api, job, "delivered", data=data)
        change(api, job, "delivered", status=200, data=data)
        change(api, job, "delivered", status=409, expected="2000.00")
        kinds, total, net, state = ["order_balance", "order_deposit"], "4500.00", "2500.00", "delivered"
    day = cash(api)["day"]
    equal("Fiili tahsilat/iade ve kasa referansları", [total, kinds, [job["id"]]],
          [day["expectedCash"], [item["kind"] for item in day["movements"]], sorted({item["reference"] for item in day["movements"]})])
    equal("Siparişin son durumu", [net, "0.00", state], [end["collected"], end["remaining"], end["status"]])
    equal("Kasa raporu hareketleri ve iş günü değişimi", sorted(kinds),
          sorted({movement["kind"] for movement in report(api, "cash")["data"]["movements"]}))
    equal("Raporun net kasa hareketi", net, report(api, "cash")["data"]["cashChange"])
    equal("Cari TL bakiyesi", "0.00", statement(api, customer)["balanceTry"])


def conversion(db, api):
    customer = party(api, "customer")
    start(api)
    lot = record(api, input_for(customer))
    target = product(api, fineness=750)
    route = f"/lots/{lot['id']}/dispatch"
    data = {"requestId": str(uuid4()), "destination": "workshop", "metalGrams": "2.000",
            "holder": "Sentetik atölye", "note": "Dönüşüme gönderim"}
    equal("Mevcut miktarı aşan çıkış", "insufficient_gold",
          request(api, route, 409, data={**data, "metalGrams": "2.501"})["status"])
    dispatched = request(api, route, 201, data=data)
    request(api, route, 200, data=data)
    equal("Aynı parti için ikinci gönderim", "conversion_exists",
          request(api, route, 409, data={**data, "requestId": str(uuid4())})["status"])
    equal("Atölyeye giden, kaynak elde ve bekleyen", ["1.500000", "0.375000", "1.500000"],
          [dispatched[key] for key in ("sentFineGrams", "remainingFineGrams", "pendingFineGrams")])
    snapshot(api, customer, [0, "0.375000", 1, 2, "1200.00", 1, "0.00", "0.000000"])
    line = {"productId": target["id"], "physicalGrams": "0.950", "metalGrams": "0.950"}
    data = {"requestId": str(uuid4()), "pieces": [line, line], "labor": "120.00", "lossFineGrams": "0.075000",
            "lossReason": "Sentetik tartım farkı", "note": "Barkodlu parçalar teslim alındı"}
    route = f"/conversions/{dispatched['id']}/receive"
    before = durable(db)
    equal("Gerekçesiz fire", "invalid_request", request(api, route, 400, data={**data, "lossReason": None})["status"])
    equal("Has gram uyuşmazlığı", "gold_not_reconciled",
          request(api, route, 409, data={**data, "lossFineGrams": "0.074999"})["status"])
    equal("Başarısız dönüşümden sonra stok ve altın aynı", before, durable(db))
    result = request(api, route, 201, data=data)
    request(api, route, 200, data=data)
    request(api, route, 409, data={**data, "requestId": str(uuid4())})
    returned = result["return"]
    equal("Dönen, fire, bekleyen, işçilik ve her stok parçası",
          ["1.425000", "0.075000", "0.000000", "120.00", ["0.712500", "0.712500"]],
          [returned["returnedFineGrams"], returned["lossFineGrams"], result["pendingFineGrams"],
           returned["labor"], [piece["fineGrams"] for piece in returned["pieces"]]])
    equal("Dönen parçaların stok bağı", 2, len({piece["barcode"] for piece in returned["pieces"]}))
    snapshot(api, customer, [2, "0.375000", 1, 2, "1200.00", 1, "0.00", "0.000000"])


def authorization(db, api):
    customer = party(api, "customer")
    data = job_data(customer, "custody")
    job = request(api, "/jobs", 201, data=data)
    request(api, subject=None, status=401)
    request(api, "/jobs", 403, subject=VIEWER, data=data)
    request(api, "/jobs", 404, branch=2, data=data)
    request(api, "/jobs", 404, branch=2, subject="fixture-b", data=data)
    request(api, f"/customers/{customer['id']}", 404, branch=2, subject="fixture-b")
    request(api, f"/receipts/custody_acceptance/{job['id']}", 404, branch=2, subject="fixture-b", area="documents")
    request(api, f"/receipts/custody_delivery/{job['id']}", 404, area="documents")
    change(api, job, "delivered", status=403, subject=VIEWER, holder="Müşteri")
    change(api, job, "delivered", status=404, branch=2, subject="fixture-b", holder="Müşteri")
    request(api, f"/lots/{uuid4()}/dispatch", 403, subject=CASHIER,
            data={"requestId": str(uuid4()), "destination": "melting", "metalGrams": "1.000", "holder": "Usta", "note": "İşlem"})
    db.sql("UPDATE pricing.branch_membership SET can_manage_accounts = true WHERE branch_id = 1 AND subject = 'fixture-cashier'",
           role=MIGRATION_ROLE)
    order_job = request(api, "/jobs", 201, data=job_data(customer, "order", amount="2500.00", targetDate="2026-12-20"))
    change(api, order_job, "cancelled", status=403, subject=CASHIER, expected="0.00")
    result = db.sql(f"""
        SELECT set_config('pricing.branch_id', '2', false);
        SELECT set_config('pricing.auth_subject', '{MANAGER}', false);
        SELECT count(*) FROM workshop.job;
        """, role=APP_ROLE)
    equal("Şube dışı doğrudan RLS görünürlüğü", "0", result.splitlines()[-1])


def concurrent_delivery(db, api):
    # Allow two independent connections through the fixture connection pool.
    customer = party(api, "customer")
    start(api)
    order_job = request(api, "/jobs", 201, data=job_data(customer, "order", amount="2500.00", deposit="500.00", targetDate="2026-12-20"))
    change(api, order_job, "ready")
    ready = Barrier(2)

    def deliver(_):
        data = new_event("delivered", expected="2000.00")
        ready.wait(timeout=5)
        return change(api, order_job, "delivered", status=None, data=data)

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(deliver, range(2)))
    equal("Eşzamanlı teslim HTTP kodları", [201, 409], sorted(status for status, _ in outcomes))
    equal("Eşzamanlı teslimde tek kabul ve tek 409", ["delivered", "invalid_transition"],
          sorted(item.get("status", "") for _, item in outcomes))
    equal("Tek kapora ve tek kalan tahsilat", "1|3|2|2|0|0|0|0|0", durable(db))
    equal("Eşzamanlılık sonrası kasa", "4500.00", cash(api)["day"]["expectedCash"])


def rollback(db, api, phase):
    customer = party(api, "customer")
    start(api)
    payload = job_data(customer, "order", amount="2500.00", deposit="500.00", targetDate="2026-12-20")
    job = None if phase == "deposit" else request(api, "/jobs", 201, data=payload)
    if phase == "balance":
        change(api, job, "ready")
    if phase == "repair":
        job = request(api, "/jobs", 201, data=job_data(customer, "repair", amount="350.00"))
        change(api, job, "sent", holder="Usta")
        change(api, job, "ready", holder="Tezgâh")
    before = durable(db)
    trigger = {"deposit": "order_deposit", "balance": "order_balance", "refund": "order_deposit_refund", "repair": "repair_fee"}[phase]
    db.sql(f"""
        CREATE FUNCTION cash.workshop_test_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NOT EXISTS (SELECT FROM workshop.job_event e WHERE (e.branch_id, e.id) = (NEW.branch_id, NEW.id)) THEN
                RAISE EXCEPTION 'Missing job event before cash write';
            END IF;
            RAISE EXCEPTION 'Synthetic workshop cash failure';
        END $$;
        CREATE TRIGGER workshop_test_failure BEFORE INSERT ON cash.movement
            FOR EACH ROW WHEN (NEW.kind = '{trigger}') EXECUTE FUNCTION cash.workshop_test_failure();
        """, role=MIGRATION_ROLE)
    if phase == "deposit":
        write = lambda status: request(api, "/jobs", status, data=payload)
    else:
        action, amount = {"refund": ("cancelled", "500.00"), "balance": ("delivered", "2000.00"),
                          "repair": ("collected", "350.00")}[phase]
        data = new_event(action, expected=amount)
        write = lambda status: change(api, job, action, status=status, data=data)
    write(503)
    # The fixture API deliberately maps Npgsql failures to a generic response. The trigger is verified in PostgreSQL.
    database_log = (db.directory / "pg.log").read_text()
    equal("Kasa hatasından önce işlem içi olay mevcut", True, "Synthetic workshop cash failure" in database_log)
    equal("Kasa hata sonrası tüm kayıt sayaçları", before, durable(db))
    db.sql("DROP TRIGGER workshop_test_failure ON cash.movement", role=MIGRATION_ROLE)
    write(201)


def migration(db, existing):
    db.migrate(workshop=False)
    if existing:
        fixtures(db)
        with db.api(fixture=True) as (api, _):
            customer = party(api, "customer")
            start(api)
            lot = record(api, input_for(customer))
            previous = snapshot(api, customer, [0, "1.875000", 1, 1, "1200.00", 1, "0.00", "0.000000"])
    db.file(MIGRATION, MIGRATION_ROLE)
    equal("Altı yeni RLS tablosu", "6", db.sql("""
        SELECT count(*) FROM pg_class WHERE relnamespace = 'workshop'::regnamespace AND relkind = 'r' AND relrowsecurity
        """))
    equal("Yeni tabloların başlangıcı", "0|0|0|1|0|0|1|0|0" if existing else "0|0|0|0|0|0|0|0|0", durable(db))
    if existing:
        with db.api(fixture=True) as (api, _):
            equal("017 öncesi hurda, hareket ve müsait gram korunur", previous, gold(api))
            data = {"requestId": str(uuid4()), "destination": "melting", "metalGrams": "2.500",
                    "holder": "Sentetik usta", "note": "Eski partiyi eritmeye gönder"}
            result = request(api, f"/lots/{lot['id']}/dispatch", 201, data=data)
            equal("016 partisinden tam gönderim", ["1.875000", "0.000000"], [result["sentFineGrams"], result["remainingFineGrams"]])


CASES = {
    "T13-MIGRATION[empty]": ("Boş şemada 001–017 ve altı boş RLS tablosu.", lambda db: migration(db, False)),
    "T13-MIGRATION[existing]": ("016 şemasındaki kayıtlar korunur ve eski hurda 017’de gönderilebilir.", lambda db: migration(db, True)),
    "T13-CUSTODY[3.250g,3.000g,585]": ("İki fiş, tek teslim, stok, altın, kasa ve cari değişimi sıfır.", custody),
    "T13-REPAIR[350TRY]": ("Durum geçmişi, atölyedeki sorumlu, tek 350 TL tahsilat ve fiziksel teslim.", lambda db, api: repair(db, api, "350.00")),
    "T13-REPAIR[0TRY]": ("Ücretsiz tamir açık kasa olmadan teslim edilir ve TL hareketi yazılmaz.", lambda db, api: repair(db, api, "0.00")),
    "T13-CONVERSION[1.500000g,0.075000g]": ("Has gram uyuşmazlığı ve tekrar reddedilir, 1.425000 g stok, 0.375000 g hurda, 0.075000 g fire.", conversion),
    "T13-ORDER[2500TRY,500TRY]": ("500 TL kapora ve 2.000 TL kalan ayrı kasa hareketleriyle bir kez yazılır.", order),
    "T13-CANCEL[500TRY]": ("500 TL iade, kaynak kaporaya bağlı ve tekrar yazılmaz.", lambda db, api: order(db, api, True)),
    "T13-AUTH[branch-2]": ("Oturumsuz 401, yetkisiz 403, yanlış şube 404 ve RLS sıfır satır.", authorization),
    "T13-RACE[delivery,2000TRY]": ("İki eşzamanlı teslimde tek 201, tek 409 ve tek kalan ödeme.", concurrent_delivery),
    **{f"T13-ROLLBACK[{phase}]": ("Kasa yazımı kontrollü 503, ara olay geri alınır ve aynı istek başarılı tekrar edilebilir.",
                                 lambda db, api, phase=phase: rollback(db, api, phase))
       for phase in ("deposit", "balance", "refund", "repair")},
}


def run(case):
    with tempfile.TemporaryDirectory(prefix="bkp-workshop-", dir="/tmp") as directory:
        db = Cluster(Path(directory))
        db.initialize()
        db.start()
        try:
            db.create_database()
            check = CASES[case][1]
            if case.startswith("T13-MIGRATION"):
                check(db)
            else:
                db.migrate()
                fixtures(db)
                db.env["ConnectionStrings__Pricing"] = db.env["ConnectionStrings__Pricing"].replace("Maximum Pool Size=1", "Maximum Pool Size=4")
                with db.api(fixture=True) as (api, _):
                    check(db, api)
        finally:
            db.control("stop", check=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    args = parser.parse_args()
    print(f"{args.case} | Beklenen {CASES[args.case][0]}", flush=True)
    try:
        run(args.case)
    except Blocked as error:
        print(f"{args.case} | Bloke | {error}", file=sys.stderr)
        sys.exit(77)
    except CalledProcessError as error:
        print(error.stderr, file=sys.stderr)
        raise
    print(f"{args.case} | Geçti", flush=True)
