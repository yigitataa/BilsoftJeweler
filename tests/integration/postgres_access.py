"""Verify the single Business Administrator role with real PostgreSQL and the API JWT handler."""

import argparse
import base64
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from threading import Barrier

from postgres_inventory import PRODUCT
from postgres_pricing import BUSINESS_A, BUSINESS_B, MIGRATION_ROLE, TESTS, Blocked, Cluster, equal, http

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "e2e"))
from panel_fixture import BUSINESS_ADMIN, PanelProvider

MIGRATION = "db/migrations/010_single_business_admin.sql"
ACCESS = "/api/v1/admin/access"
BRANCHES = "/api/v1/admin/branches"
EXISTING_MEMBER = "fixture-a-viewer"
OTHER_ADMIN = "fixture-other-business-admin"


def call(api, path, token, status=200, *, method="GET", body=None):
    headers = {"Authorization": f"Bearer {token}"} if token else None
    return http(api, path, status, method=method, body=body, headers=headers)


def business(business_id=BUSINESS_A):
    return f"{ACCESS}/businesses/{business_id}"


def change(api, token, member, action, *, tenant=BUSINESS_A, status=200):
    return call(api, business(tenant) + "/users/" + member["id"] + "/" + action, token, status, method="POST",
                body={"expectedVersion": member["version"]})


def find_member(api, token, subject, tenant=BUSINESS_A):
    return next(user for user in call(api, business(tenant), token)["users"] if user["subject"] == subject)


@contextmanager
def api_host(db):
    if not TESTS.is_file():
        raise Blocked("Release JWT test hostu gerekli.")
    with PanelProvider(db.directory, "http://127.0.0.1:3000", short_lifetime=8).serve() as provider:
        db.env.update(PanelFixture__Issuer=provider.issuer,
                      PanelFixture__SigningKey=base64.b64encode(provider.key).decode())
        with db.api(panel_fixture=True) as (api, _):
            yield api, provider


def fixture(db):
    db.seed_branches()
    db.file("tests/integration/branch_memberships.sql", MIGRATION_ROLE)
    db.sql(f"""
        INSERT INTO pricing.branch VALUES (3, '{BUSINESS_A}', 'demo-a-ek');
        INSERT INTO pricing.price_rule (branch_id, version, spread) VALUES (3, 1, 0.03);
        SELECT access_admin.import_legacy_memberships();
        SELECT access_admin.bootstrap_business_admin('{BUSINESS_A}', '{BUSINESS_ADMIN}');
        SELECT access_admin.bootstrap_business_admin('{BUSINESS_B}', '{OTHER_ADMIN}');
    """, role=MIGRATION_ROLE)


def upgrade(db):
    db.migrate(single_admin=False)
    fixture(db)
    db.sql(f"""
        BEGIN;
        SELECT set_config('pricing.auth_subject', '{BUSINESS_ADMIN}', true);
        SELECT access_admin.change_access('{BUSINESS_A}', NULL, 'invite', NULL, 'pending@example.test',
            true, '[]', decode(repeat('ab',32), 'hex'));
        SELECT access_admin.change_access('{BUSINESS_A}', NULL, 'invite', NULL, 'member@example.test',
            false, '[{{"branchId":1,"roles":["STOCK","VIEWER"]}}]', decode(repeat('bc',32), 'hex'));
        SELECT set_config('pricing.auth_subject', 'fixture-old-staff', true);
        SELECT access_admin.claim_invitation('member@example.test', decode(repeat('bc',32), 'hex'));
        COMMIT;
    """, role=MIGRATION_ROLE)

    def membership_state():
        return db.sql("SELECT jsonb_agg(to_jsonb(m) ORDER BY subject, branch_id) FROM pricing.branch_membership m")

    before = membership_state()
    old_audit = db.sql("SELECT count(*) FROM access_admin.audit")
    db.file(MIGRATION, MIGRATION_ROLE)
    equal("010 önceki etkin şube yetkilerini aynen korudu", True, before == membership_state())
    equal("Bekleyen kaydın durumu ve geçmiş denetim sayısı", "disabled|1|1", db.sql(f"""
        SELECT status, (SELECT count(*) FROM access_admin.audit WHERE action = 'retire_invite'),
            (SELECT count(*) - {int(old_audit)} FROM access_admin.audit)
        FROM access_admin.account WHERE email = 'pending@example.test'
    """))
    equal("Kod, rol kataloğu ve bağlama işlevi kaldırıldı", "t|t|0", db.sql("""
        SELECT to_regclass('access_admin.branch_grant') IS NULL,
               to_regprocedure('access_admin.claim_invitation(text,bytea)') IS NULL,
               (SELECT count(*) FROM information_schema.columns WHERE table_schema='access_admin'
                 AND table_name='account' AND column_name LIKE 'invitation_%')
    """))
    with api_host(db) as (api, provider):
        staff = provider.jwt("fixture-old-staff")
        admin = provider.jwt(BUSINESS_ADMIN)
        equal("Önceki stok üyesinin şubesi korundu", ["demo"], [b["slug"] for b in call(api, BRANCHES, staff)])
        equal("Önceki stok üyesine yönetici rolü atanmadı", [], call(api, ACCESS + "/scopes", staff))
        call(api, BRANCHES + "/1/inventory/products", staff, 201, method="POST", body=PRODUCT | {"sku": "D10-EXISTING"})
        call(api, BRANCHES + "/1/price-rule", staff, 404, method="PUT", body={"expectedVersion": 1, "spread": .02})
        users = call(api, business(), admin)["users"]
        equal("Kullanıcı listesinde açık davet yok, eski stok üyesi var", [False, True],
              [any(u["email"] == "pending@example.test" for u in users),
               any(u["subject"] == "fixture-old-staff" for u in users)])


def full_permissions(db, subject):
    return db.sql(f"""
        SELECT m.branch_id, count(*) FILTER (WHERE p.value = 'true'::jsonb)
        FROM pricing.branch_membership m,
             LATERAL jsonb_each(to_jsonb(m) - 'subject' - 'branch_id') p
        WHERE m.subject = '{subject}' GROUP BY m.branch_id ORDER BY m.branch_id
    """)


def manager_modules(db, api, provider):
    manager = provider.jwt(BUSINESS_ADMIN)
    equal("Yönetici kapsamı", [{"id": BUSINESS_A, "label": "demo"}], call(api, ACCESS + "/scopes", manager))
    equal("Mevcut iki A şubesi", ["demo", "demo-a-ek"], [b["slug"] for b in call(api, BRANCHES, manager)])
    for module in ("price-rule", "market-prices", "inventory", "sales", "cash", "accounts", "gold"):
        call(api, f"{BRANCHES}/1/{module}", manager)
        call(api, f"{BRANCHES}/2/{module}", manager, 404)
    equal("Yönetici iki A şubesinde tüm 14 işlem iznine sahip", "1|14\n3|14", full_permissions(db, BUSINESS_ADMIN))
    db.sql(f"INSERT INTO pricing.branch VALUES (4, '{BUSINESS_A}', 'demo-a-yeni')", role=MIGRATION_ROLE)
    call(api, BRANCHES + "/4/inventory", manager)
    equal("Yeni A şubesinde de 14 izin", "1|14\n3|14\n4|14", full_permissions(db, BUSINESS_ADMIN))


def access_change(db, api, provider):
    owner = provider.jwt(BUSINESS_ADMIN)
    staff = provider.jwt(EXISTING_MEMBER)
    before = find_member(api, owner, EXISTING_MEMBER)
    equal("Mevcut üye yalnız önceki şube yetkisine sahip", [False, ["demo"]],
          [before["businessAdmin"], before["branches"]])
    equal("Mevcut hesap için yönetim kapsamı boş", [], call(api, ACCESS + "/scopes", staff))
    after = change(api, owner, before, "grant")["user"]
    equal("Tek rol kendi işletmesinin iki şubesini açtı", [True, ["demo", "demo-a-ek"]],
          [after["businessAdmin"], after["branches"]])
    equal("Aynı açık JWT ile yönetici rolü", "1|14\n3|14", full_permissions(db, EXISTING_MEMBER))
    call(api, BRANCHES + "/3/inventory", staff)
    call(api, BRANCHES + "/2/inventory", staff, 404)
    change(api, owner, before, "disable", status=409)
    disabled = change(api, owner, after, "disable")["user"]
    equal("Erişim kaldırıldı", [False, "disabled", []],
          [disabled["businessAdmin"], disabled["status"], disabled["branches"]])
    call(api, BRANCHES + "/3/inventory", staff, 404)
    call(api, business(), staff, 404)
    equal("Denetim aktör ve işlem sıralaması", "grant_admin|fixture-business-admin\ndisable|fixture-business-admin",
          db.sql("SELECT action, actor FROM access_admin.audit WHERE action <> 'bootstrap' ORDER BY id"))


def isolation(db, api, provider):
    owner = provider.jwt(BUSINESS_ADMIN)
    other = provider.jwt(OTHER_ADMIN)
    foreign = find_member(api, other, OTHER_ADMIN, BUSINESS_B)
    call(api, business(BUSINESS_B), owner, 404)
    call(api, business(), other, 404)
    change(api, owner, foreign, "grant", status=404)
    change(api, owner, foreign, "disable", tenant=BUSINESS_B, status=404)
    equal("İzin dışı işlemler denetim veya atama yazmadı", "0",
          db.sql("SELECT count(*) FROM access_admin.audit WHERE action <> 'bootstrap'"))


def last_admin(db, api, provider, race):
    owner = provider.jwt(BUSINESS_ADMIN)
    first = find_member(api, owner, BUSINESS_ADMIN)
    if race:
        runner = provider.jwt(EXISTING_MEMBER)
        promoted = change(api, owner, find_member(api, owner, EXISTING_MEMBER), "grant")["user"]
        barrier = Barrier(2)

        def revoke(token, user):
            barrier.wait(timeout=5)
            return change(api, token, user, "disable", status=None)

        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(revoke, owner, first), executor.submit(revoke, runner, promoted)]
            results = [future.result() for future in futures]
        equal("Eşzamanlı kendi erişimini kaldırma", [200, 409], sorted(status for status, _ in results))
        equal("Reddedilen istek son yöneticiye takıldı", "last_admin",
              next(body for status, body in results if status == 409)["status"])
    else:
        equal("Son etkin yöneticiyi kaldırma yanıtı", "last_admin",
              change(api, owner, first, "disable", status=409)["status"])
        call(api, BRANCHES + "/1/inventory", owner)
    equal("Etkin İşletme Yöneticisi sayısı", "1", db.sql(f"""
        SELECT count(*) FROM access_admin.account
        WHERE business_id = '{BUSINESS_A}' AND business_admin AND status = 'active'
    """))


def obsolete_routes(_db, api, provider):
    owner = provider.jwt(BUSINESS_ADMIN)
    target = find_member(api, owner, EXISTING_MEMBER)
    for path, method, body in [
        (ACCESS + "/claim", "POST", {"code": "synthetic"}),
        (business() + "/invitations", "POST", {"email": "synthetic@example.test"}),
        (business() + "/users/" + target["id"], "PUT", {"expectedVersion": 1}),
        (business() + "/users/" + target["id"] + "/renew", "POST", {"expectedVersion": 1}),
    ]:
        call(api, path, owner, 404, method=method, body=body)


CASES = {
    "A10-MIGRATION[issued-and-active]": "Açık kod iptal edilir, 09A etkin şube izinleri ve denetim geçmişi korunur.",
    "A10-ADMIN": "Tek rol A’nın tüm modüllerini ve yeni şubeyi açar. B’ye erişim 404.",
    "A10-ACCESS": "Mevcut hesaba rol ataması, sürüm denetimi, erişim iptali ve aynı JWT ile 404.",
    "A10-ISOLATION": "Diğer işletmede kullanıcı listeleme, rol atama ve erişim kaldırma 404.",
    "A10-LAST[single]": "Son etkin yönetici kaldırma 409 ve yönetici çalışmaya devam eder.",
    "A10-LAST[concurrent]": "Eşzamanlı kaldırma 200/409 ve bir etkin yönetici.",
    "A10-REMOVED": "Önceki davet, kabul, yenileme ve çoklu rol atama uçları 404.",
}


def run(case):
    with tempfile.TemporaryDirectory(prefix="bkp-single-admin-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            if case == "A10-MIGRATION[issued-and-active]":
                return upgrade(db)
            db.migrate()
            fixture(db)
            with api_host(db) as (api, provider):
                if case.startswith("A10-LAST"):
                    return last_admin(db, api, provider, race=case.endswith("[concurrent]"))
                return {"A10-ADMIN": manager_modules, "A10-ACCESS": access_change,
                        "A10-ISOLATION": isolation, "A10-REMOVED": obsolete_routes}[case](db, api, provider)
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
        print(f"{args.case} | Bloke | {error}", file=sys.stderr)
        sys.exit(77)
    print(f"{args.case} | Geçti", flush=True)
