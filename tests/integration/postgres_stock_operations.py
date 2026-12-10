"""Exercise physical inventory operations and opening imports against PostgreSQL."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from subprocess import CalledProcessError
import sys
import tempfile
from threading import Barrier
from uuid import uuid4

from postgres_accounts import accounts, statement
from postgres_cash import call as cash, start
from postgres_gold import fixtures as gold_fixtures
from postgres_inventory import call as inventory, product, receipt, seed_legacy_stock
from postgres_pricing import APP_ROLE, BUSINESS_A, Blocked, Cluster, equal, http, MIGRATION_ROLE, ROOT
from postgres_reports import report
from postgres_sales import MANAGER, VIEWER, payload, refund, sales
from postgres_workshop import job_data, request as workshop

MIGRATION = "db/migrations/018_stock_operations.sql"
SAMPLES = ROOT / "src/web/public/ornekler/acilis"


def ops(api, path="", status=200, *, branch=1, actor=MANAGER, data=None):
    return http(api, f"/api/v1/admin/branches/{branch}/stock-operations{path}", status,
                method="POST" if data is not None else "GET", body=data,
                headers={"X-Test-Subject": actor} if actor else None)


def fixtures(db):
    gold_fixtures(db)
    db.sql(f"""
        INSERT INTO pricing.branch VALUES (3, '{BUSINESS_A}', 'demo-a-ek');
        INSERT INTO pricing.price_rule (branch_id, version, spread) VALUES (3, 1, .03);
        SELECT access_admin.bootstrap_business_admin('{BUSINESS_A}', '{MANAGER}');
        """, role=MIGRATION_ROLE)


def pieces(api, count, branch=1, **details):
    card = product(api, branch, **details)
    return [inventory(api, "/pieces", 201, branch=branch, data=receipt(card)) for _ in range(count)]


def stock(api, branch=1):
    return [piece["barcode"] for piece in inventory(api, branch=branch)["pieces"] if piece["available"]]


def count_start(api):
    return ops(api, "/counts", 201, data={"requestId": str(uuid4())})["header"]["id"]


def count_action(api, count, action, status=201, *, data=None, **options):
    return ops(api, f"/counts/{count}/{action}", status, data=data or {}, **options)


def summary(view):
    rows = view["rows"]
    return [sum(row["expected"] for row in rows), sum(row["scanned"] for row in rows),
            sum(row["expected"] and not row["scanned"] for row in rows),
            sum(row["scanned"] and not row["expected"] for row in rows)]


def count_basic(db, api):
    local = pieces(api, 3)
    external = pieces(api, 1, 3)[0]["barcode"]
    count = count_start(api)
    count_action(api, count, "scan", data={"barcode": local[0]["barcode"]})
    duplicate = count_action(api, count, "scan", 200, data={"barcode": local[0]["barcode"].lower()})
    equal("Tekrar barkodda adet değişmez", ["duplicate_barcode", [3, 1, 2, 0]],
          [duplicate["scanStatus"], summary(duplicate["count"])])
    count_action(api, count, "scan", data={"barcode": local[1]["barcode"]})
    for code, issue in ((external, "other_branch"), ("BK-D999999", "unknown_barcode"), ("ABC-14", "invalid_barcode")):
        equal(f"Barkod gerekçesi ({issue})", issue, count_action(api, count, "scan", data={"barcode": code})["scanStatus"])

    finished = count_action(api, count, "finish")
    equal("Bitirme anında sayım [beklenen, sayılan, eksik, fazla] ve satılabilir stok", [[3, 2, 1, 0], 3],
          [summary(finished), len(stock(api))])
    reason = {"reason": "Sentetik raf sayımı"}
    count_action(api, count, "apply", data=reason)
    count_action(api, count, "apply", 200, data=reason)
    equal("Onaydan sonra tek çıkış ve iki stok", [2, "count_out|Sentetik raf sayımı"],
          [len(stock(api)), db.sql("SELECT kind,reason FROM inventory.stock_movement WHERE count_id IS NOT NULL")])

    recovery = count_start(api)
    for item in local:
        count_action(api, recovery, "scan", data={"barcode": item["barcode"]})
    equal("Sonraki sayımda bulunan parça fazla", [2, 3, 0, 1], summary(count_action(api, recovery, "finish")))
    count_action(api, recovery, "apply", data={"reason": "Sentetik parça bulundu"})
    equal("Bulunan parça aynı barkodla tekrar stokta", sorted(item["barcode"] for item in local), sorted(stock(api)))
    movements = report(api, "stock")["data"]["movements"]
    equal("Rapor sayım hareketinden kayda açılır", [["count_in", recovery], ["count_out", count]],
          [[row["kind"], row["countId"]] for row in movements if row["countId"]])


def race(left, right):
    gate = Barrier(2)

    def run(call):
        gate.wait(timeout=5)
        return call()

    with ThreadPoolExecutor(max_workers=2) as pool:
        left_future = pool.submit(run, left)
        right_future = pool.submit(run, right)
        return left_future.result(), right_future.result()


def count_sale(db, api, outcome):
    a, b, c = pieces(api, 3)
    start(api)
    count = count_start(api)
    for item in (a, b):
        count_action(api, count, "scan", data={"barcode": item["barcode"]})
    count_action(api, count, "finish")
    approval = {"reason": "Sentetik onay"}
    if outcome == "race":
        sale_result, applied_result = race(
            lambda: sales(api, status=None, data=payload(c)),
            lambda: count_action(api, count, "apply", None, data=approval),
        )
        equal("Eşzamanlı satış ve onaydan biri ilerledi", [201, 409], sorted([sale_result[0], applied_result[0]]))
        if sale_result[0] == 201:
            equal("Satış kazanırsa sayım inceleme ister", "count_review_required", applied_result[1]["status"])
        else:
            equal("Sayım kazanırsa satış stoktan çekilen parçayı satamaz", "piece_unavailable", sale_result[1]["status"])
        equal("Eksik parça için tek stok çıkışı", "1", db.sql(
            f"SELECT count(*) FROM inventory.stock_movement m JOIN inventory.piece p ON p.id=m.piece_id "
            f"WHERE p.barcode='{c['barcode']}' AND m.kind IN ('sold','count_out')"))
        return

    sale = sales(api, status=201, data=payload(c))
    pending = count_action(api, count, "apply", 409, data=approval)["value"]
    row = next(row for row in pending["rows"] if row["barcode"] == c["barcode"])
    equal("Satılan eksik parça çakışır", ["sold", True, False], [row["state"], row["conflict"], row["scanned"]])
    decision = {"barcode": row["barcode"], "version": row["version"], "decision": "keep", "reason": "Asıl satış kaydı doğrulandı"}
    count_action(api, count, "review", data=decision)
    if outcome == "refund":
        refund(api, sale)
        pending = count_action(api, count, "apply", 409, data=approval)["value"]
        row = next(row for row in pending["rows"] if row["barcode"] == c["barcode"])
        equal("İade eski inceleme sürümünü geçersiz kılar", ["stock", None], [row["state"], row["decision"]])
        count_action(api, count, "review", 409, data=decision)
        count_action(api, count, "review", data=decision | {"version": row["version"], "reason": "İade kaydı doğrulandı"})
    count_action(api, count, "apply", data=approval)
    equal("Sayım ikinci stok çıkışı üretmez", [3 if outcome == "refund" else 2, "0"],
          [len(stock(api)), db.sql("SELECT count(*) FROM inventory.stock_movement WHERE kind = 'count_out'")])


def transfer_new(api, piece, status=201, **kwargs):
    data = {"requestId": str(uuid4()), "target": "3", "barcodes": [piece["barcode"]]} | kwargs.pop("fields", {})
    return ops(api, "/transfers", status, data=data, **kwargs)


def transfer_action(api, id, action, status=201, **opts):
    return ops(api, f"/transfers/1/{id}/{action}", status, data={}, branch=opts.pop("branch", 3 if action == "receive" else 1), **opts)


def transfer_flow(db, api):
    piece = pieces(api, 1)[0]
    start(api)
    sale = sales(api, status=201, data=payload(piece))
    refund(api, sale)
    draft = transfer_new(api, piece)
    id = draft["header"]["id"]
    equal("Taslak stok değişimine yol açmaz", ["draft", [piece["barcode"]], []], [draft["header"]["status"], stock(api), stock(api, 3)])
    first, second = race(lambda: transfer_action(api, id, "send", None), lambda: transfer_action(api, id, "send", None))
    equal("Çift gönderim tek çıkış", [200, 201], sorted([first[0], second[0]]))
    equal("Gönderimde stok iki şubede de boş", ["sent", [], []], [first[1]["header"]["status"], stock(api), stock(api, 3)])
    sales(api, status=409, data=payload(piece))
    inventory(api, f"/pieces/{piece['barcode']}", 404, branch=3)
    first, second = race(lambda: transfer_action(api, id, "receive", None), lambda: transfer_action(api, id, "receive", None))
    equal("Çift teslim tek giriş", [200, 201], sorted([first[0], second[0]]))
    equal("Barkod aynı ve satışa hedefte açık", ["received", [], [piece["barcode"]]],
          [first[1]["header"]["status"], stock(api), stock(api, 3)])
    equal("Fiziksel kimlik, önceki satış ve iade geçmişi, transfer hareketleri",
          "1|5|1|1|1|1", db.sql("""
          SELECT count(DISTINCT COALESCE(p.origin_id,p.id)), count(*),
            count(*) FILTER (WHERE m.kind='sold'),count(*) FILTER (WHERE m.kind='returned'),
            count(*) FILTER (WHERE m.kind='transfer_out'),count(*) FILTER (WHERE m.kind='transfer_in')
          FROM inventory.piece p JOIN inventory.stock_movement m ON (m.branch_id,m.piece_id)=(p.branch_id,p.id)
          """))
    equal("Her iki rapor aynı transfer belgesine açılır", [id, id], [
        next(row["transferId"] for row in report(api, "stock", branch=branch)["data"]["movements"] if row["transferId"])
        for branch in (1, 3)])
    start(api, branch=3)
    target_sale = sales(api, status=201, branch=3, subject=MANAGER, data=payload(piece))
    equal("Aynı barkod hedef şubede satılabildi", [], stock(api, 3))
    refund(api, target_sale, branch=3)
    return_draft = transfer_new(api, piece, branch=3, fields={"target": "1"})
    returned = return_draft["header"]["id"]
    ops(api, f"/transfers/3/{returned}/send", 201, branch=3, data={})
    ops(api, f"/transfers/3/{returned}/receive", 201, branch=1, data={})
    equal("Kaynağa geri transfer aynı barkodla tek güncel stok satırı", [[piece["barcode"]], [], 1],
          [stock(api), stock(api, 3), len(inventory(api)["pieces"])])


def count_transfer(db, api):
    piece = pieces(api, 1)[0]
    count = count_start(api)
    id = transfer_new(api, piece)["header"]["id"]
    transfer_action(api, id, "send")
    count_action(api, count, "finish")
    reason = {"reason": "Gönderim mutabakatı"}
    pending = count_action(api, count, "apply", 409, data=reason)["value"]["rows"][0]
    equal("Yoldaki parça incelemeye ayrıldı", ["in_transit", True], [pending["state"], pending["conflict"]])
    count_action(api, count, "review", data={"barcode": piece["barcode"], "version": pending["version"],
        "decision": "keep", "reason": "Transfer belgesi doğrulandı"})
    count_action(api, count, "apply", data=reason)
    transfer_action(api, id, "receive")
    equal("Transfer tek çıkış üretti ve sayım ikinci kez düşmedi", [[], [piece["barcode"]], "1|0"],
          [stock(api), stock(api, 3), db.sql("""
              SELECT count(*) FILTER (WHERE kind='transfer_out'), count(*) FILTER (WHERE kind='count_out')
              FROM inventory.stock_movement
          """)])


def authorized(db, api):
    piece = pieces(api, 1)[0]
    ops(api, status=401, actor=None)
    ops(api, status=404, branch=2)
    ops(api, "/counts", 403, actor=VIEWER, data={"requestId": str(uuid4())})
    ops(api, "/opening/preview", 403, actor=VIEWER, data=files())
    db.sql("""
        INSERT INTO pricing.branch_membership (subject,branch_id,can_write_catalog,can_receive_stock)
        VALUES ('fixture-a',2,true,true), ('fixture-cashier',3,false,false);
        UPDATE pricing.branch_membership SET can_write_catalog=true,can_receive_stock=true
        WHERE subject='fixture-cashier' AND branch_id=1;
        """, role=MIGRATION_ROLE)
    equal("Çift üyelik olsa da işletme dışı transfer yasak", "different_business",
          transfer_new(api, piece, 403, fields={"target": "2"})["status"])
    equal("Hedefte salt okuma transfer için yetersiz", "forbidden",
          transfer_new(api, piece, 403, actor="fixture-cashier")["status"])
    transfer = transfer_new(api, piece)["header"]["id"]
    ops(api, f"/transfers/1/{transfer}", 404, branch=2, actor="fixture-b")
    transfer_action(api, transfer, "receive", 403, branch=1)
    row = db.sql(f"""
        SELECT set_config('pricing.auth_subject', 'fixture-b', false);
        SELECT set_config('pricing.branch_id', '2', false);
        SELECT count(*) FROM stock_ops.transfer WHERE id='{transfer}';
        """, role=APP_ROLE)
    equal("RLS şube/işletme dışı satır göstermedi", "0", row.splitlines()[-1])


def files(invalid=False):
    return {kind: (SAMPLES / name).read_text() for kind, name in (
        ("products", "urunler.csv"), ("pieces", "parcalar-hatali.csv" if invalid else "parcalar.csv"),
        ("cash", "kasa.csv"), ("accounts", "cariler.csv"))}


def read_import(api, payload=None):
    return ops(api, "/opening/preview", data=payload or files())


def apply_import(api, preview, status=201, payload=None):
    return ops(api, "/opening/apply", status, data={"files": payload or files(), "token": preview["token"]})


def import_counts(db):
    return db.sql("""
        SELECT (SELECT count(*) FROM inventory.product),(SELECT count(*) FROM inventory.piece),
               (SELECT count(*) FROM inventory.stock_movement),(SELECT count(*) FROM cash.register_day),
               (SELECT count(*) FROM accounts.party),(SELECT count(*) FROM accounts.entry),
               (SELECT count(*) FROM stock_ops.import_package),(SELECT count(*) FROM stock_ops.import_line)
        """)


def opening(db, api):
    loaded = files()
    original = read_import(api, loaded)
    totals = original["totals"]
    equal("Önizleme sıfır yazım", "0|0|0|0|0|0|0|0", import_counts(db))
    equal("Önizleme ürün, parça, fiziksel, metal, has, kasa ve ayrı cari", [1, 2, "5.500", "5.200", "4.810000", "2000.00", "500.00", "800.00"],
          [totals[key] for key in ("products", "pieces", "physicalGrams", "metalGrams", "fineGrams", "cashTry", "customerTry", "supplierTry")])
    first, second = race(lambda: apply_import(api, original, None), lambda: apply_import(api, original, None))
    equal("Eşzamanlı onay bir kez yazar", [200, 201], sorted([first[0], second[0]]))
    applied = first[1]
    repeat = read_import(api, loaded)
    equal("Tekrar yükleme aynı paket ve toplamlar", [applied["packageId"], original["totals"]], [repeat["packageId"], repeat["totals"]])
    equal("Tek ürün, iki parça, tek kasa, iki cari ve altı kaynak satırı", "1|2|2|1|2|2|1|6", import_counts(db))
    equal("Gerçek stok ve kasa", [2, "2000.00"], [len(stock(api)), cash(api)["day"]["expectedCash"]])
    cards = {card["kind"]: card for card in accounts(api)["parties"]}
    equal("Gerçek müşteri ve tedarikçi TL", ["500.00", "800.00"],
          [statement(api, cards[kind])["balanceTry"] for kind in ("customer", "supplier")])

    changed = loaded | {"cash": "acilis_tl\n2500,00\n", "accounts": loaded["accounts"].replace("800,00", "850,00")}
    invalid = read_import(api, changed)
    equal("Mevcut kasa ve cari açılışının üstüne yazılmaz", ["account_opening_exists", "cash_opening_exists"],
          sorted(row["problem"] for row in invalid["rows"] if row["problem"]))
    apply_import(api, invalid, 400, changed)
    equal("Engellenen tekrar iş kaydı oluşturmaz", "1|2|2|1|2|2|1|6", import_counts(db))


def opening_invalid(db, api):
    invalid = files(True)
    preview = read_import(api, invalid)
    equal("Metal gramı fiziksel gramdan büyük satır hatalı", [["pieces", 3, "invalid_value"]],
          [[row["kind"], row["line"], row["problem"]] for row in preview["rows"] if row["status"] == "invalid"])
    apply_import(api, preview, 400, invalid)
    duplicate = files() | {"pieces": files()["pieces"].replace("ACILIS-14-02", "ACILIS-14-01")}
    equal("Paket içi yinelenen kaynak kodları", ["duplicate", "duplicate"],
          [row["status"] for row in read_import(api, duplicate)["rows"] if row["kind"] == "pieces"])
    equal("Geçersiz paketlerde sıfır yazım", "0|0|0|0|0|0|0|0", import_counts(db))


def opening_stale(db, api):
    source = files() | {"accounts": "ad;tutar;yon;birim;tur\nSentetik Müşteri 14;500,00;BORC;TL;MUSTERI\n"
                                      "Sentetik Müşteri 14;1,250000;BORC;HAS_GRAM;MUSTERI\n"
                                      "Sentetik Tedarikçi 14;2,125000;ALACAK;HAS_GRAM;TEDARIKCI\n"}
    planned = read_import(api, source)
    start(api)
    stale = apply_import(api, planned, 409, source)
    equal("Kasa arada açıldığında yeniden önizleme", "preview_changed", stale["status"])
    equal("Onaydan önce yalnız harici kasa açılışı", "0|0|0|1|0|0|0|0", import_counts(db))
    preview = stale["value"]
    equal("Sütun eşlemesi, TL/has gram ayrımı ve eşleşen kasa", [5, "500.00", "1.250000", "-2.125000", "matched"],
          [next(col["column"] for group in preview["columns"] if group["kind"] == "accounts" for col in group["fields"] if col["field"] == "tur"),
           preview["totals"]["customerTry"], preview["totals"]["customerFineGrams"], preview["totals"]["supplierFineGrams"],
           next(row["status"] for row in preview["rows"] if row["kind"] == "cash")])
    apply_import(api, preview, payload=source)
    cards = {card["kind"]: card for card in accounts(api)["parties"]}
    equal("Gerçek ekstre birimleri", ["500.00", "1.250000", "-2.125000"],
          [statement(api, cards["customer"])["balanceTry"], statement(api, cards["customer"])["balanceFineGrams"],
           statement(api, cards["supplier"])["balanceFineGrams"]])


def injected_failure(db, api, phase):
    if phase == "import":
        preview = read_import(api)
        before = import_counts(db)
        write = lambda status: apply_import(api, preview, status)
        relation, event, condition = "accounts.entry", "INSERT", "NEW.kind = 'opening'"
        intermediate = "(SELECT count(*) FROM inventory.piece) = 2 AND (SELECT count(*) FROM cash.register_day) = 1"
    else:
        piece = pieces(api, 1)[0]
        if phase == "count":
            count = count_start(api)
            count_action(api, count, "finish")
            write = lambda status: count_action(api, count, "apply", status, data={"reason": "Sentetik fark"})
            kind, expected_custody = "count_out", "missing"
        else:
            id = transfer_new(api, piece)["header"]["id"]
            if phase == "receive":
                transfer_action(api, id, "send")
            write = lambda status: transfer_action(api, id, phase, status)
            kind, expected_custody = ("transfer_out", "in_transit") if phase == "send" else ("transfer_in", "stock")
        before = [stock(api), stock(api, 3), db.sql("SELECT count(*) FROM inventory.stock_movement")]
        relation, event, condition = "inventory.stock_movement", "INSERT", f"NEW.kind = '{kind}'"
        intermediate = f"EXISTS (SELECT FROM inventory.piece WHERE id=NEW.piece_id AND custody='{expected_custody}')"
    db.sql(f"""
        CREATE FUNCTION stock_ops.synthetic_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NOT ({intermediate}) THEN RAISE EXCEPTION 'intermediate write absent'; END IF;
            RAISE EXCEPTION 'synthetic stage14 failure';
        END $$;
        CREATE TRIGGER synthetic_failure BEFORE {event} ON {relation}
            FOR EACH ROW WHEN ({condition}) EXECUTE FUNCTION stock_ops.synthetic_failure();
        """, role=MIGRATION_ROLE)
    write(503)
    log = (db.directory / "pg.log").read_text()
    equal("Ara yazım tetikleyicide görüldü", True, "synthetic stage14 failure" in log)
    after = import_counts(db) if phase == "import" else [stock(api), stock(api, 3), db.sql("SELECT count(*) FROM inventory.stock_movement")]
    equal("Hata sonrasında kalıcı yazım yok", before, after)
    db.sql(f"DROP TRIGGER synthetic_failure ON {relation}", role=MIGRATION_ROLE)
    write(201)


def migrate(db, existing):
    db.migrate(stock_operations=False)
    if existing:
        fixtures(db)
        seed_legacy_stock(db)
        with db.api(fixture=True) as (api, _):
            start(api)
            customer = accounts(api, "/parties", 201,
                data={"requestId": str(uuid4()), "kind": "customer", "name": "017 Sentetik müşteri"})
            custody = workshop(api, "/jobs", 201, data=job_data(customer, "custody"))
        legacy = db.sql("SELECT id, barcode FROM inventory.piece")
    db.file(MIGRATION, MIGRATION_ROLE)
    equal("Sekiz yeni RLS tablosu", "8", db.sql("""
        SELECT count(*) FROM pg_class WHERE relnamespace='stock_ops'::regnamespace AND relkind='r' AND relrowsecurity
        """))
    if existing:
        with db.api(fixture=True) as (api, _):
            equal("017 stok barkodu ve mevcut kasa korundu", [legacy, ["BK-D000001"], "2000.00"],
                  [db.sql("SELECT id, barcode FROM inventory.piece"), stock(api), cash(api)["day"]["expectedCash"]])
            equal("017 emanet kaydı korundu", custody, workshop(api)["jobs"][0])
            equal("Taşınan şema sayımı doğru açar", [1, 0, 1, 0], summary(ops(api, f"/counts/{count_start(api)}")))
    else:
        equal("Yeni ve çekirdek tablolar boş", "0|0|0|0|0|0|0|0", import_counts(db))


CASES = {
    "T18-MIGRATION[empty]": ("001–018 ve sekiz yeni RLS tablosu.", lambda db: migrate(db, False)),
    "T18-MIGRATION[existing,017]": ("017 barkodu ve 2.000 TL kasa korunur. Sayım eski parçayı bulur.", lambda db: migrate(db, True)),
    "T18-COUNT[3,2,1]": ("3 beklenen, 2 sayılan, 1 eksik, tekrar ve yanlış kod uyarıları. Onayda tek çıkış ve sonradan tek geri giriş.", count_basic),
    "T18-COUNT[sold]": ("Sayım sırasında satışta inceleme gerekir ve ikinci çıkış oluşmaz.", lambda db, api: count_sale(db, api, "sold")),
    "T18-COUNT[refund]": ("Satış iadesi eski çakışma incelemesini geçersiz kılar.", lambda db, api: count_sale(db, api, "refund")),
    "T18-COUNT[transfer]": ("Yoldaki eksik parça incelemeye ayrılır ve ikinci kez stoktan düşmez.", count_transfer),
    "T18-RACE[sale,apply]": ("Eşzamanlı satış ve sayım onayında yalnız bir çıkış.", lambda db, api: count_sale(db, api, "race")),
    "T18-TRANSFER[1,3]": ("Çift gönderim ve teslim 201/200. Yolda iki stok boş. Aynı barkod ve geçmiş hedefte korunur, geri transfer tek satır.", transfer_flow),
    "T18-AUTH[1,2,3]": ("Oturumsuz, yetkisiz ve başka işletme/şube erişimi reddedilir.", authorized),
    "T18-IMPORT[2,2000TRY,500TRY,800TRY]": ("Yazımsız önizleme, atomik tekrar, aynı toplamlar, kaynak ve açılış koruması.", opening),
    "T18-IMPORT[invalid,duplicate]": ("Hatalı tartım ve mükerrer kaynak satırları iş kaydı üretmez.", opening_invalid),
    "T18-IMPORT[stale,1.250000g,-2.125000g]": ("Güncel önizleme zorunlu. TL ve has gram ayrı, mevcut kasa aynı.", opening_stale),
    **{f"T18-ROLLBACK[{phase}]": ("Tetikleyici ara yazımdan sonra 503 üretir, tüm veri korunur ve tekrar geçer.",
        lambda db, api, phase=phase: injected_failure(db, api, phase)) for phase in ("count", "send", "receive", "import")},
}


def main(case):
    with tempfile.TemporaryDirectory(prefix="bkp-stock-ops-", dir="/tmp") as directory:
        db = Cluster(Path(directory))
        db.initialize()
        db.start()
        try:
            db.create_database()
            verify = CASES[case][1]
            if case.startswith("T18-MIGRATION"):
                verify(db)
            else:
                db.migrate()
                fixtures(db)
                with db.api(fixture=True) as (api, _):
                    verify(db, api)
        finally:
            db.control("stop", check=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    case = parser.parse_args().case
    print(f"{case} | Beklenen: {CASES[case][0]}", flush=True)
    try:
        main(case)
    except Blocked as error:
        print(f"{case} | Bloke | {error}", file=sys.stderr)
        sys.exit(77)
    except CalledProcessError as error:
        print(error.stderr, file=sys.stderr)
        raise
    print(f"{case} | Geçti")
