"""Run the TL cash contract against isolated PostgreSQL and the ASP.NET test host."""

import argparse
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from postgres_inventory import seed_legacy_stock, totals as stock_totals, call as inventory_call
from postgres_pricing import APP_ROLE, MIGRATION_ROLE, ROOT, TESTS, Blocked, Cluster, equal, http, wait_for

NEW_MIGRATION = "db/migrations/004_cash_register.sql"
REOPEN_MIGRATION = "db/migrations/011_cash_reopening.sql"
CONFIRMATION_MIGRATION = "db/migrations/015_cash_count_confirmation.sql"


def call(api, path="", status=200, *, branch=1, subject="fixture-a", data=None):
    return http(api, f"/api/v1/admin/branches/{branch}/cash{path}", status,
                method="GET" if data is None else "POST", body=data,
                headers={"X-Test-Subject": subject} if subject else None)


def start(api, amount="2000.00", **kwargs):
    return call(api, "/open", 201, data={"openingAmount": amount}, **kwargs)


def movement(kind="cash_in", amount="500.00", reason="Deneme nakit işlemi", reference=""):
    return {"requestId": str(uuid4()), "kind": kind, "amount": amount, "reason": reason, "reference": reference}


def move(api, day, data, status=201, **kwargs):
    return call(api, f"/{day['id']}/movements", status, data=data, **kwargs)


def close(api, day, count, status=200, *, confirmation=None, **kwargs):
    payload = {"countedCash": count, "reopenCount": day.get("reopenCount", 0)}
    if confirmation is not None:
        payload["confirmation"] = confirmation
    return call(api, f"/{day['id']}/close", status, data=payload, **kwargs)


def reopen(api, day, status=200, **kwargs):
    return call(api, f"/{day['id']}/reopen", status, data={"reopenCount": day["reopenCount"]}, **kwargs)


def counts(db):
    return db.sql("""
        SELECT (SELECT count(*) FROM cash.register_day),
               (SELECT count(*) FROM cash.register_day WHERE closed_at IS NULL),
               (SELECT count(*) FROM cash.register_day WHERE closed_at IS NOT NULL),
               (SELECT count(*) FROM cash.movement)
        """, role=MIGRATION_ROLE)


def fixtures(db):
    db.seed_branches()
    db.file("tests/integration/branch_memberships.sql", MIGRATION_ROLE)
    db.sql("""
        INSERT INTO pricing.branch_membership (subject, branch_id, can_open_cash, can_write_cash_movement, can_create_sale)
        VALUES ('fixture-cashier', 1, true, true, true);
        UPDATE pricing.branch_membership SET can_open_cash = true, can_write_cash_movement = true,
            can_close_cash = true, can_create_sale = true, can_return_sale = true
        WHERE subject IN ('fixture-a', 'fixture-b');
        """, role=MIGRATION_ROLE)


def verify_layout(db):
    equal("RLS etkin tablolar", "movement,register_day", db.sql("""
        SELECT string_agg(relname, ',' ORDER BY relname)
        FROM pg_class WHERE relnamespace = 'cash'::regnamespace AND relrowsecurity AND relkind = 'r'
        """))
    equal("Boş kasa sayacı", "0|0|0|0", counts(db))


def existing(db):
    for migration in ("001_pricing.sql", "002_branch_authorization.sql", "003_inventory.sql"):
        db.file("db/migrations/" + migration, MIGRATION_ROLE)
    db.seed_branches()
    db.file("tests/integration/branch_memberships.sql", MIGRATION_ROLE)
    db.sql("UPDATE pricing.branch_membership SET can_write_catalog = true, can_receive_stock = true WHERE subject = 'fixture-a'",
           role=MIGRATION_ROLE)
    db.seed_rate()
    before_prices = db.persisted_rows()
    seed_legacy_stock(db)
    before = stock_totals(db)
    db.file(NEW_MIGRATION, MIGRATION_ROLE)
    verify_layout(db)
    equal("Mevcut fiyat verileri aynı", before_prices, db.persisted_rows())
    equal("Ürün, tekil parça ve hareket sayısı aynı", before, stock_totals(db))
    db.file("db/migrations/005_sales.sql", MIGRATION_ROLE)
    db.file("db/migrations/006_accounts.sql", MIGRATION_ROLE)
    db.file(REOPEN_MIGRATION, MIGRATION_ROLE)
    db.file("db/migrations/012_purchase_documents_and_sale_baskets.sql", MIGRATION_ROLE)
    with db.api(fixture=True) as (api, _):
        inventory = inventory_call(api)
        equal("Eski kart, barkod, stok ve üyelik erişilebilir",
              ["DEMO-GMS-01", "BK-D000001", True, {"canWriteCatalog": True, "canReceiveStock": True}],
              [inventory["products"][0]["sku"], inventory["pieces"][0]["barcode"],
               inventory["pieces"][0]["available"], inventory["permissions"]])
        equal("Yeni kasa izinleri varsayılan kapalı", {"canOpen": False, "canWriteMovement": False, "canClose": False},
              call(api)["permissions"])


def demo(db, api):
    equal("Açılış öncesi", None, call(api)["day"])
    day = start(api)
    equal("Açılış", ["2000.00", "2000.00", "0.00"], [day["openingAmount"], day["expectedCash"], day["cardTotal"]])
    incoming = move(api, day, movement(reason="Kasa takviyesi", reference="DEMO-IN"))
    expense = move(api, day, movement("expense", "150.00", "Ofis gideri", "DEMO-EXP"))
    card = move(api, day, movement("card_in", "300.00", "POS tahsilatı", "DEMO-POS"))
    for item, kind, ref in ((incoming, "cash_in", "DEMO-IN"), (expense, "expense", "DEMO-EXP"), (card, "card_in", "DEMO-POS")):
        equal("Şube, gün, tür, kullanıcı ve referans",
              [1, day["id"], day["businessDate"], kind, "fixture-a", ref],
              [item[key] for key in ("branchId", "dayId", "businessDate", "kind", "actorSubject", "reference")])
        assert item["occurredAt"]
    visible = call(api)["day"]
    equal("Toplam ve hareket sayısı", ["2350.00", "300.00", 3],
          [visible["expectedCash"], visible["cardTotal"], len(visible["movements"])])
    mismatch = close(api, day, "2340.00", 409)
    equal("Sayım reddi", ["count_mismatch", {"expectedCash": "2350.00", "countedCash": "2340.00", "difference": "-10.00"}],
          [mismatch["status"], mismatch["reconciliation"]])
    equal("Farktan sonra kasa açık", "1|1|0|3", counts(db))
    accepted = close(api, day, "2350.00")
    assert accepted["closedAt"]
    equal("Kapanışta sayım, kart ve hareketler", ["2350.00", "300.00", 3],
          [accepted["countedCash"], accepted["cardTotal"], len(accepted["movements"])])
    equal("Kapalı kasada hareket", "cash_closed", move(api, day, movement(), 409)["status"])
    equal("Kapalı aynı günde açılış", "day_already_exists",
          call(api, "/open", 409, data={"openingAmount": "1.00"})["status"])
    equal("Kalıcı kapanış ve hareketler", "1|0|1|3", counts(db))


def input_rejection(db, api, amount):
    equal("Geçersiz açılış", {"status": "invalid_opening"},
          call(api, "/open", 400, data={"openingAmount": amount}))
    equal("Kasa kaydı yazılmadı", "0|0|0|0", counts(db))


def exact_money(db, api):
    day = start(api, "0")
    move(api, day, movement("cash_in", "0.10"))
    again = movement("cash_in", "0.20")
    saved = move(api, day, again)
    equal("Tekrar aynı hareket", saved, move(api, day, again, 200))
    equal("İstek kimliği farklı tutarda reddedilir", "movement_conflict",
          move(api, day, again | {"amount": "0.21"}, 409)["status"])
    move(api, day, movement("cash_out", "0.10"))
    move(api, day, movement("card_in", "0.01"))
    equal("Gerekçesiz hareket", {"status": "invalid_movement"}, move(api, day, movement(reason=" "), 400))
    equal("Üç ondalıklı hareket", {"status": "invalid_movement"}, move(api, day, movement(amount="0.011"), 400))
    equal("Üç ondalıklı sayım", {"status": "invalid_count"}, close(api, day, "0.201", 400))
    view = call(api)["day"]
    equal("Tam kuruş hesabı ve otomatik referans", ["0.20", "0.01", True],
          [view["expectedCash"], view["cardTotal"], saved["reference"].startswith("manual:")])
    equal("Dört hareket", "1|1|0|4", counts(db))


def parallel_open(db, api):
    def compete(_):
        return call(api, "/open", None, data={"openingAmount": "2000.00"})
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(compete, range(2)))
    equal("İki açılışın HTTP kodları", [201, 409], sorted(code for code, _ in replies))
    equal("Tek açık gün", "1|1|0|0", counts(db))
    direct = db.sql("""
        INSERT INTO cash.register_day (branch_id, id, business_date, opening_amount, opened_by, opened_at)
        SELECT branch_id, gen_random_uuid(), business_date + 1, 0, opened_by, now()
        FROM cash.register_day WHERE branch_id = 1
        """, role=MIGRATION_ROLE, check=False)
    equal("Uygulama kilidinden bağımsız açık gün unique index", True,
          direct.returncode != 0 and "23505" in direct.stderr and "cash_one_open_day" in direct.stderr)


def parallel_close(db, api):
    day = start(api)
    def compete(_):
        return close(api, day, "2000.00", None)
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(compete, range(2)))
    equal("İki kapanışın HTTP kodları", [200, 409], sorted(code for code, _ in replies))
    equal("Tek kapalı kayıt", "1|0|1|0", counts(db))


def authorization(db, api):
    call(api, status=401, subject=None)
    call(api, "/open", 401, subject=None, data={"openingAmount": "10.00"})
    call(api, "/open", 403, subject="fixture-a-viewer", data={"openingAmount": "10.00"})
    call(api, status=404, branch=2)
    day = start(api, subject="fixture-cashier")
    expected = {"canOpen": False, "canWriteMovement": False, "canClose": False}
    equal("Salt okuma izinleri", expected, call(api, subject="fixture-a-viewer")["permissions"])
    move(api, day, movement(), 403, subject="fixture-a-viewer")
    close(api, day, "2000.00", 403, subject="fixture-cashier")
    close(api, day, "2000.00", 403, subject="fixture-a-viewer")
    move(api, day, movement(), 404, branch=2, subject="fixture-b")
    close(api, day, "2000.00", 404, branch=2, subject="fixture-b")
    move(api, day, movement("sale_cash"), 400)
    move(api, day, movement(), subject="fixture-cashier")
    equal("RLS bağlamı olmadan satırlar", "0|0", db.sql("""
        SELECT (SELECT count(*) FROM cash.register_day), (SELECT count(*) FROM cash.movement)
        """, role=APP_ROLE))
    direct = db.sql(f"""
        BEGIN;
        SET LOCAL pricing.auth_subject = 'fixture-a-viewer';
        SET LOCAL pricing.branch_id = '1';
        INSERT INTO cash.movement VALUES (1, '{day['id']}', gen_random_uuid(), 'cash_in',
            1, 'RLS deneme', 'RLS', 'fixture-a-viewer', now());
        ROLLBACK;
        """, role=APP_ROLE, check=False)
    equal("RLS salt okuma doğrudan hareket yazımı", True, direct.returncode != 0 and "42501" in direct.stderr)
    equal("Yalnız izinli hareket", "1|1|0|1", counts(db))


def midnight(db, api, clockfile):
    day = start(api)
    equal("İstanbul 23:59:59 tarihinde açılış", "2026-12-03", day["businessDate"])
    replacement = clockfile.with_suffix(".tmp")
    replacement.write_text("2026-12-03T21:00:00Z")
    replacement.replace(clockfile)
    view = call(api)
    equal("Gece yarısında eski kasa görünür ve açık kalır", ["2026-12-04", "2026-12-03", None],
          [view["businessDate"], view["day"]["businessDate"], view["day"]["closedAt"]])
    blocked = call(api, "/open", 409, data={"openingAmount": "20.00"})
    equal("İkinci günde açılış engeli", ["previous_day_open", "2026-12-03"],
          [blocked["status"], blocked["businessDate"]])
    equal("Eski güne yeni hareket yok", "previous_day_open", move(api, day, movement(), 409)["status"])
    close(api, day, "2000.00")
    equal("Yeni gün açıldı", "2026-12-04", start(api, "20.00")["businessDate"])
    equal("Eski gün kapalı, yeni gün açık", "2|1|1|0", counts(db))


def ordered_race(db, api, movement_first):
    day = start(api)
    payload = movement()
    lock = "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND classid=4294967295 AND objid=4294967295 AND "
    amount = "2500.00" if movement_first else "2000.00"
    write = lambda: move(api, day, payload, None)
    finish = lambda: close(api, day, amount, None)
    commands = [write, finish] if movement_first else [finish, write]
    with subprocess.Popen(db.psql(), cwd=ROOT, env=db.env, text=True, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as holder, ThreadPoolExecutor(max_workers=2) as pool:
        try:
            holder.stdin.write("BEGIN; SELECT pg_advisory_xact_lock(-1);\n")
            holder.stdin.flush()
            wait_for(lambda: db.sql(lock + "granted") == "1", "kasa kilidi tutuldu")
            first = pool.submit(commands[0])
            wait_for(lambda: db.sql(lock + "NOT granted") == "1", "ilk HTTP isteği kilitte")
            second = pool.submit(commands[1])
            wait_for(lambda: db.sql(lock + "NOT granted") == "2", "ikinci HTTP isteği kilitte")
            equal("Aynı kilitteki HTTP istekleri", "2", db.sql(lock + "NOT granted"))
            holder.communicate("COMMIT;\n", timeout=5)
            one, two = first.result(), second.result()
        finally:
            if holder.poll() is None:
                holder.kill()
                holder.wait()

    if movement_first:
        equal("Hareket önce: 201, kapanış 200 ve harekete dahil 2500.00", [201, 200, "2500.00"],
              [one[0], two[0], two[1]["expectedCash"]])
        equal("Kalıcı bir kapanış ve bir hareket", "1|0|1|1", counts(db))
    else:
        equal("Kapanış önce: 200, hareket 409 ve cash_closed", [200, 409, "cash_closed"],
              [one[0], two[0], two[1]["status"]])
        equal("Kalıcı bir kapanış, hareket yok", "1|0|1|0", counts(db))


def commerce(db, api):
    start(api)
    db.sql("""
        CREATE TABLE cash.fixture_sale (label text PRIMARY KEY);
        GRANT INSERT ON cash.fixture_sale TO bilsoft_app;
        """, role=MIGRATION_ROLE)
    result = db.run("dotnet", str(TESTS), "cash-commerce-fixture", check=False)
    print(result.stdout, end="")
    if result.stderr:
        print(result.stderr, file=sys.stderr)
    equal("Ticari işlem fixture çıkışı", 0, result.returncode)
    equal("Çağıranın kayıtları ve kasa hareketleri birlikte kalıcı", "committed-refund,committed-sale", db.sql(
        "SELECT string_agg(label, ',' ORDER BY label) FROM cash.fixture_sale", role=MIGRATION_ROLE))
    state = call(api)["day"]
    equal("Satış ve iadelerin net fiziksel ve kart etkisi", ["3150.00", "275.00", 4],
          [state["expectedCash"], state["cardTotal"], len(state["movements"])])


def reopening_upgrade(db):
    db.migrate(cash_reopening=False, purchase_documents=False)
    fixtures(db)
    clockfile = db.directory / "cash-clock"
    clockfile.write_text("2026-12-03T09:00:00Z")
    db.env["CashFixture__ClockFile"] = str(clockfile)
    db.sql("""
        INSERT INTO cash.register_day (branch_id, id, business_date, opening_amount, opened_by, opened_at,
                closed_by, closed_at, counted_amount, closing_expected_amount, closing_card_amount)
        VALUES (1, '10000000-0000-4000-8000-000000000011', '2026-12-03', 2000, 'fixture-a', '2026-12-03T07:00:00Z',
                'fixture-a', '2026-12-03T08:00:00Z', 2500, 2500, 300);
        INSERT INTO cash.movement (branch_id, day_id, id, kind, amount, reason, operation_reference, actor_subject, occurred_at)
        VALUES (1, '10000000-0000-4000-8000-000000000011', gen_random_uuid(), 'cash_in', 500,
                'Deneme', 'LEGACY-CASH', 'fixture-a', '2026-12-03T07:30:00Z'),
               (1, '10000000-0000-4000-8000-000000000011', gen_random_uuid(), 'card_in', 300,
                'Deneme', 'LEGACY-POS', 'fixture-a', '2026-12-03T07:40:00Z');
        """, role=MIGRATION_ROLE)
    db.file(REOPEN_MIGRATION, MIGRATION_ROLE)
    with db.api(fixture=True) as (api, _):
        original = call(api)["day"]
        equal("Yükseltme sonrası özgün kapanış", ["2500.00", "300.00", 0],
              [original["countedCash"], original["cardTotal"], original["reopenCount"]])
        reopened = reopen(api, original)
        equal("Aynı gün ve hareketler, devreden nakit ve POS",
              [original["id"], original["movements"], "2500.00", "300.00", None, 1],
              [reopened["id"], reopened["movements"], reopened["expectedCash"], reopened["cardTotal"],
               reopened["closedAt"], reopened["reopenCount"]])
        event = reopened["reopenings"][0]
        equal("Arşivde kapanış ve yeniden açan yönetici",
              [original["closedAt"], "fixture-a", "2500.00", "2500.00", "300.00", "fixture-a"],
              [event[key] for key in ("closedAt", "closedBy", "countedCash", "expectedCash", "cardTotal", "reopenedBy")])


def reopening_lifecycle(db, api):
    day = start(api)
    close(api, day, "2000.00")
    with ThreadPoolExecutor(max_workers=2) as clients:
        def attempt():
            return call(api, f"/{day['id']}/reopen", status=None, data={"reopenCount": 0})

        results = list(clients.map(lambda _: attempt(), range(2)))
    equal("Eşzamanlı yeniden açılış", [200, 409], sorted(code for code, _ in results))
    current = call(api)["day"]
    equal("Tek arşiv ve tek açık kayıt", [1, 1, "1|1|0|0"],
          [current["reopenCount"], len(current["reopenings"]), counts(db)])
    equal("Eski sayım formu açık günü kapatamaz", "cash_changed", close(api, day, "2000.00", 409)["status"])
    move(api, current, movement(amount="100.00"))
    closed = close(api, current, "2100.00")
    equal("Önceki sayım ve yeni kapanış", ["2000.00", "2100.00", 1],
          [closed["reopenings"][0]["countedCash"], closed["countedCash"], len(closed["movements"])])
    equal("Eski yeniden açma isteği yeni kapanışı değiştiremez", "cash_changed", reopen(api, day, 409)["status"])
    second = reopen(api, closed)
    equal("İki arşiv kaydı ve son bakiye", ["2100.00", "2100.00", "2000.00"],
          [second["expectedCash"], *(event["countedCash"] for event in second["reopenings"])])
    assert second == call(api)["day"]
    equal("RLS altında eski kapanışlar yabancı işletmeye görünmez", "0", db.sql("""
        SET pricing.auth_subject = 'fixture-b';
        SET pricing.branch_id = '1';
        SELECT count(*) FROM cash.register_reopening
        """, role=APP_ROLE))


def reopening_permissions(db, api, clockfile):
    day = start(api, subject="fixture-cashier")
    close(api, day, "2000.00")
    reopen(api, day, 401, subject=None)
    reopen(api, day, 403, subject="fixture-cashier")
    reopen(api, day, 403, subject="fixture-a-viewer")
    reopen(api, day, 404, subject="fixture-b")
    reopen(api, day, 404, subject="fixture-b", branch=2)
    call(api, f"/{day['id']}/reopen", 400, data={"reopenCount": -1})
    clockfile.write_text("2026-12-03T21:00:00Z")
    equal("İstanbul gece yarısından sonra eski kasa açılamaz", "reopen_day_mismatch",
          reopen(api, day, 409)["status"])
    start(api)
    equal("Eski gün korunur, yeni iş gününde olağan açılış çalışır", "2|1|1|0", counts(db))


def confirmed_shortage(db, api):
    day = start(api)
    mismatch = close(api, day, "1990", 409)
    equal("İlk kapanış farkı", {"expectedCash": "2000.00", "countedCash": "1990.00", "difference": "-10.00"},
          mismatch["reconciliation"])
    equal("İlk istekte kapanış ve hareket yok", "1|1|0|0", counts(db))
    close(api, day, "1990", 400, confirmation="invalid")
    close(api, day, "1990", 403, confirmation=mismatch["confirmation"], subject="fixture-cashier")
    close(api, day, "1990", 404, confirmation=mismatch["confirmation"], subject="fixture-b")
    close(api, day, "1989", 409, confirmation=mismatch["confirmation"])
    move(api, day, movement("cash_in", "5.00"))
    changed = close(api, day, "1990", 409, confirmation=mismatch["confirmation"])
    equal("Eski onayla kapanmaz, güncel fark gelir", "count_mismatch", changed["status"])
    equal("Güncel beklenen ve fark", ["2005.00", "-15.00"],
          [changed["reconciliation"]["expectedCash"], changed["reconciliation"]["difference"]])
    move(api, day, movement("cash_in", "1.00"))
    move(api, day, movement("cash_out", "1.00"))
    current = close(api, day, "1990", 409, confirmation=changed["confirmation"])
    equal("Toplamı değiştirmeyen hareketlerde de yeniden onay", "count_mismatch", current["status"])
    with ThreadPoolExecutor(max_workers=2) as threads:
        replies = list(threads.map(
            lambda _: close(api, day, "1990.00", None, confirmation=current["confirmation"]), range(2)))
    equal("Eşzamanlı onaylardan biri kapanır", [200, 409], sorted(status for status, _ in replies))
    saved = next(body for status, body in replies if status == 200)
    equal("Beklenen, sayılan ve kapatan ayrı kaydedildi", ["2005.00", "1990.00", "fixture-a"],
          [saved["expectedCash"], saved["countedCash"], saved["closedBy"]])
    equal("Onay ticari hareket eklemez", "1|0|1|3", counts(db))
    reopened = reopen(api, saved)
    history = reopened["reopenings"][0]
    equal("Yeniden açınca fark geçmişte kalır", ["2005.00", "1990.00", "fixture-a"],
          [history["expectedCash"], history["countedCash"], history["closedBy"]])
    stale = close(api, reopened, "1990", 409, confirmation=current["confirmation"])
    equal("Yeniden açılan gün yeni onay ister", "count_mismatch", stale["status"])


def confirmation_upgrade(db):
    db.migrate(cash_count_confirmation=False)
    fixtures(db)
    with db.api(fixture=True) as (api, _):
        day = start(api)
        closed = close(api, day, "2000")
        reopened = reopen(api, closed)
        legacy = reopened["reopenings"]
        close(api, reopened, "2000")
        db.file(CONFIRMATION_MIGRATION, MIGRATION_ROLE)
        saved = call(api)["day"]
        equal("014 kapanışı ve geçmiş tutarı korundu", [day["id"], "2000.00", "2000.00", legacy],
              [saved["id"], saved["countedCash"], saved["expectedCash"], saved["reopenings"]])
        reopened = reopen(api, saved)
        mismatch = close(api, reopened, "2010", 409)
        equal("Fazla sayım ilk istekte kapanmaz", "10.00", mismatch["reconciliation"]["difference"])
        accepted = close(api, reopened, "2010", confirmation=mismatch["confirmation"])
        equal("Fazla sayım onayla kapanır", ["2000.00", "2010.00"],
              [accepted["expectedCash"], accepted["countedCash"]])


BAD_INPUT = {"C05-INPUT[-1]": "-1", "C05-INPUT[0.001]": "0.001", "C05-INPUT[1000000000000]": "1000000000000"}
CASES = {
    "C05-MIGRATION[empty]": "001–004 boş PostgreSQL kümesine uygulanır.",
    "C05-MIGRATION[existing]": "04 şeması, üye kayıtları, stok ve fiyat korunarak yükselir.",
    "C05-DEMO": "2000+500−150 nakit, 300 ayrı kart; −10.00 reddi ve doğru sayımla kapanış.",
    "C05-OPEN[parallel]": "İki açılıştan biri kabul edilir; veritabanı ikinci açık günü engeller.",
    "C05-CLOSE[parallel]": "İki eşzamanlı kapanıştan yalnız biri kabul edilir.",
    "C05-AUTH": "Kasiyer açar ve hareket yazar; yönetici kapatır; salt okuma ve farklı şube engellenir.",
    "C05-CENTS": "Tam kuruş, nakit çıkışı, geçersiz hareket/sayım ve yeniden deneme.",
    "C05-DAY[23:59:59→00:00]": "Europe/Istanbul günü dönerken önceki gün açık kalır.",
    "C05-RACE[movement-first]": "Önceki nakit hareketi kapanış toplamına dahil edilir.",
    "C05-RACE[close-first]": "Kapanıştan sonra yarışan hareket HTTP 409 alır.",
    "C05-COMMERCE": "Çağıranın işleminde satış/iade hareketi, yetki, commit ve rollback.",
    "C11-REOPEN[upgrade]": "Eski kapanış yükseltme sonrası aynı kayıtla yeniden açılır. Nakit, POS ve önceki sayım korunur.",
    "C11-REOPEN[parallel]": "Tek eşzamanlı açılış, eski istek reddi, hareket sonrası yeni sayım ve iki geçmiş kayıt.",
    "C11-REOPEN[permission-midnight]": "Oturum, izin, şube ve İstanbul iş günü sınırı korunur.",
    "C15-CONFIRM[shortage,1990TRY]": "İlk istek 409, değişen kasa yeniden onay ister, ikinci onayla kapanır ve geçmişte fark korunur.",
    "C15-MIGRATION[existing,surplus]": "014 kapanışı ve geçmişi korunur. 015 sonrası 10 TL fazla sayım ikinci onayla kapanır.",
    **{case: f"{value} açılış tutarı reddedilir." for case, value in BAD_INPUT.items()},
}


def run_case(case):
    with tempfile.TemporaryDirectory(prefix="bkp-cash-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            if case == "C05-MIGRATION[existing]":
                existing(db)
                return
            if case == "C15-MIGRATION[existing,surplus]":
                confirmation_upgrade(db)
                return
            if case == "C11-REOPEN[upgrade]":
                reopening_upgrade(db)
                return
            if case == "C05-MIGRATION[empty]":
                db.migrate(sales=False, cash_reopening=False)
                verify_layout(db)
                return
            db.migrate()
            fixtures(db)
            db.env["ConnectionStrings__Pricing"] = db.env["ConnectionStrings__Pricing"].replace(
                "Maximum Pool Size=1", "Maximum Pool Size=4")
            clockfile = db.directory / "cash-clock"
            if case.startswith("C05-DAY") or case == "C11-REOPEN[permission-midnight]":
                clockfile.write_text("2026-12-03T20:59:59Z")
                db.env["CashFixture__ClockFile"] = str(clockfile)
            with db.api(fixture=True) as (api, _):
                if case in BAD_INPUT:
                    input_rejection(db, api, BAD_INPUT[case])
                elif case.startswith("C05-DAY"):
                    midnight(db, api, clockfile)
                elif case.startswith("C05-RACE"):
                    ordered_race(db, api, case.endswith("[movement-first]"))
                elif case == "C11-REOPEN[permission-midnight]":
                    reopening_permissions(db, api, clockfile)
                elif case == "C15-CONFIRM[shortage,1990TRY]":
                    confirmed_shortage(db, api)
                elif case == "C11-REOPEN[parallel]":
                    reopening_lifecycle(db, api)
                else:
                    {"C05-DEMO": demo, "C05-OPEN[parallel]": parallel_open, "C05-CLOSE[parallel]": parallel_close,
                     "C05-AUTH": authorization, "C05-CENTS": exact_money, "C05-COMMERCE": commerce}[case](db, api)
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
