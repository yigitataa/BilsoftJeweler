"""Verify 09A authorization with PostgreSQL and the API's JWT authentication handler."""

import argparse
import base64
import json
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from threading import Barrier

from postgres_inventory import PRODUCT
from postgres_pricing import APP_ROLE, BUSINESS_A, BUSINESS_B, MIGRATION_ROLE, TESTS, Blocked, Cluster, equal, http

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "e2e"))
from panel_fixture import BUSINESS_ADMIN, INVITED_EMAIL, INVITED_SUBJECT, PanelProvider

MIGRATION = "db/migrations/009_user_access.sql"
ACCESS = "/api/v1/admin/access"
BRANCHES = "/api/v1/admin/branches"
SECOND_ADMIN = "fixture-second-admin"
OTHER_ADMIN = "fixture-other-business-admin"


def call(api, path, token, status=200, *, method="GET", body=None):
    headers = {"Authorization": f"Bearer {token}"} if token else None
    return http(api, path, status, method=method, body=body, headers=headers)


def business(business_id=BUSINESS_A):
    return f"{ACCESS}/businesses/{business_id}"


def assignment(branch_id, *roles):
    return {"branchId": str(branch_id), "roles": list(roles)}


def access(*assignments, admin=False):
    return {"businessAdmin": admin, "assignments": list(assignments)}


def invite(api, token, email=INVITED_EMAIL, *, grants=None, tenant=BUSINESS_A, status=201):
    plan = grants if grants is not None else access(assignment(1, "STOCK", "VIEWER"))
    return call(api, business(tenant) + "/invitations", token, status, method="POST", body={"email": email, "access": plan})


def claim(api, token, code, status=200):
    return call(api, ACCESS + "/claim", token, status, method="POST", body={"code": code})


def assign(api, token, member, grants, *, tenant=BUSINESS_A, status=200):
    return call(api, business(tenant) + "/users/" + member["id"], token, status, method="PUT",
                body={"access": grants, "expectedVersion": member["version"]})


def change(api, token, member, action, *, tenant=BUSINESS_A, status=200):
    return call(api, business(tenant) + "/users/" + member["id"] + "/" + action, token, status, method="POST",
                body={"expectedVersion": member["version"]})


def find_member(api, token, subject, tenant=BUSINESS_A):
    return next(user for user in call(api, business(tenant), token)["users"] if user["subject"] == subject)


def person(provider, email=INVITED_EMAIL, verified=True, subject=INVITED_SUBJECT):
    return provider.jwt(subject, email=email, email_verified=verified)


@contextmanager
def api_host(db, scim_status=None):
    if not TESTS.is_file():
        raise Blocked("Release JWT test hostu gerekli.")
    with PanelProvider(db.directory, "http://127.0.0.1:3000", short_lifetime=8).serve() as provider:
        db.env.update(PanelFixture__Issuer=provider.issuer,
                      PanelFixture__SigningKey=base64.b64encode(provider.key).decode())
        if scim_status:
            db.env["PanelFixture__ScimStatus"] = str(scim_status)
        with db.api(panel_fixture=True) as (api, _):
            yield api, provider


def fixture(db):
    db.seed_branches()
    db.sql(f"""
        INSERT INTO pricing.branch VALUES (3, '{BUSINESS_A}', 'demo-a-ek');
        INSERT INTO pricing.price_rule (branch_id, version, spread) VALUES (3, 1, 0.03);
        SELECT access_admin.bootstrap_business_admin('{BUSINESS_A}', '{BUSINESS_ADMIN}');
        SELECT access_admin.bootstrap_business_admin('{BUSINESS_B}', '{OTHER_ADMIN}');
    """, role=MIGRATION_ROLE)


def upgrade(db):
    db.migrate(access=False)
    db.seed_branches()
    db.file("tests/integration/branch_memberships.sql", MIGRATION_ROLE)
    db.sql("""
        INSERT INTO pricing.branch_membership (subject, branch_id, can_write_catalog, can_receive_stock)
            VALUES ('fixture-legacy-stock', 1, true, true);
        INSERT INTO pricing.branch_membership (subject, branch_id, can_manage_price_rule, can_write_catalog,
            can_receive_stock, can_open_cash, can_write_cash_movement, can_close_cash, can_create_sale,
            can_return_sale, can_manage_accounts, can_manage_purchases, can_collect_receivables,
            can_buy_gold, can_exchange_gold, can_manage_gold)
            VALUES ('fixture-legacy-all', 1, true, true, true, true, true, true, true, true, true, true, true, true, true, true);
        INSERT INTO pricing.branch_membership (subject, branch_id, can_write_catalog, can_open_cash)
            VALUES ('fixture-legacy-mixed', 1, true, true);
    """, role=MIGRATION_ROLE)

    def memberships():
        return db.sql("SELECT jsonb_agg(to_jsonb(m) ORDER BY subject, branch_id) FROM pricing.branch_membership m")

    with api_host(db) as (api, provider):
        subjects = ("fixture-a", "fixture-b", "fixture-a-viewer", "fixture-legacy-stock", "fixture-legacy-all",
                    "fixture-legacy-mixed")
        before = [call(api, BRANCHES, provider.jwt(subject)) for subject in subjects]
        old = memberships()
        db.file(MIGRATION, MIGRATION_ROLE)
        equal("Önceki üyelik sütunlarının tamamı aynı", True, memberships() == old)
        equal("A/B ve tüm eski hesapların şube erişimi aynı", before,
              [call(api, BRANCHES, provider.jwt(subject)) for subject in subjects])
        for subject in subjects:
            equal(f"{subject} yönetim kapsamı", [], call(api, ACCESS + "/scopes", provider.jwt(subject)))
        db.sql(f"SELECT access_admin.bootstrap_business_admin('{BUSINESS_A}', '{BUSINESS_ADMIN}')", role=MIGRATION_ROLE)
        manager = provider.jwt(BUSINESS_ADMIN)
        names = {user["subject"]: user["assignments"][0]["roles"][0]
                 for user in call(api, business(), manager)["users"] if not user["businessAdmin"]}
        equal("Eski rol eşlemesi", {"fixture-a": "PRICING", "fixture-a-viewer": "VIEWER",
                                   "fixture-legacy-stock": "STOCK", "fixture-legacy-all": "LEGACY",
                                   "fixture-legacy-mixed": "LEGACY"}, names)
        equal("Tüm eski işlem izinleri yönetici yetkisine yükselmedi", [],
              call(api, ACCESS + "/scopes", provider.jwt("fixture-legacy-all")))
        phantom = provider.jwt("fixture-a", audience="other-audience")
        call(api, ACCESS + "/scopes", phantom, 401)
        call(api, business(), provider.jwt("fixture-legacy-all"), 404)
        equal("Eski stok yazımı halen geçerli", "D09A-LEGACY",
              call(api, BRANCHES + "/1/inventory/products", provider.jwt("fixture-legacy-stock"), 201,
                   method="POST", body=PRODUCT | {"sku": "D09A-LEGACY"})["sku"])


def manager_modules(db, api, provider):
    manager = provider.jwt(BUSINESS_ADMIN)
    equal("İşletme kapsamı", [{"id": BUSINESS_A, "label": "demo"}], call(api, ACCESS + "/scopes", manager))
    equal("A şubeleri", ["demo", "demo-a-ek"], [b["slug"] for b in call(api, BRANCHES, manager)])
    for module in ("price-rule", "market-prices", "inventory", "sales", "cash", "accounts", "gold"):
        call(api, f"{BRANCHES}/1/{module}", manager)
        call(api, f"{BRANCHES}/2/{module}", manager, 404)
    equal("Yönetici bit maskesi", "1|16383\n3|16383", db.sql(f"""
        SELECT branch_id, access_admin.legacy_mask(m) FROM pricing.branch_membership m
        WHERE subject = '{BUSINESS_ADMIN}' ORDER BY branch_id
    """))
    db.sql(f"INSERT INTO pricing.branch VALUES (4, '{BUSINESS_A}', 'demo-a-yeni')", role=MIGRATION_ROLE)
    call(api, BRANCHES + "/4/inventory", manager)
    equal("Yeni A şubesinde de tüm yetkiler", "16383", db.sql(f"""
        SELECT access_admin.legacy_mask(m) FROM pricing.branch_membership m
        WHERE subject = '{BUSINESS_ADMIN}' AND branch_id = 4
    """))


def lifecycle(db, api, provider):
    manager = provider.jwt(BUSINESS_ADMIN)
    staff = person(provider)
    pending = invite(api, manager, grants=access(assignment(1, "STOCK", "VIEWER"), assignment(3, "PRICING")))
    assert pending["code"] and pending["user"]["status"] == "pending"
    equal("Bekleyen davette sağlayıcı yönetim yetkisi yok", "application_invite", pending["provisioning"])
    equal("Davetten önce üyelik yok", [], call(api, BRANCHES, staff))
    claim(api, staff, pending["code"])
    claim(api, staff, pending["code"], 404)
    member = find_member(api, manager, INVITED_SUBJECT)
    equal("Davet kodu kullanıcı listesinde görünmez", False,
          pending["code"] in json.dumps(call(api, business(), manager)))
    equal("Bağlanan durum ve sürüm", ["active", 2], [member["status"], member["version"]])
    equal("Şubeye göre rol birleşimi", ["demo", "demo-a-ek"], [b["slug"] for b in call(api, BRANCHES, staff)])
    call(api, BRANCHES + "/1/inventory/products", staff, 201, method="POST", body=PRODUCT | {"sku": "D09A-STOCK"})
    call(api, BRANCHES + "/3/inventory/products", staff, 403, method="POST", body=PRODUCT | {"sku": "D09A-NO"})
    call(api, BRANCHES + "/1/price-rule", staff, 404, method="PUT", body={"expectedVersion": 1, "spread": .05})
    call(api, BRANCHES + "/3/price-rule", staff)
    call(api, BRANCHES + "/1/cash/open", staff, 403, method="POST", body={"openingAmount": "200.00"})
    call(api, BRANCHES + "/2/inventory", staff, 404)
    call(api, business(), staff, 404)
    updated = assign(api, manager, member, access(assignment(3, "STOCK")))["user"]
    assign(api, manager, member, access(assignment(1, "STOCK")), status=409)
    call(api, BRANCHES + "/1/inventory", staff, 404)
    call(api, BRANCHES + "/3/inventory/products", staff, 201, method="POST", body=PRODUCT | {"sku": "D09A-MOVED"})
    equal("Şube değişikliğinde yalnız yeni şube", ["demo-a-ek"], [b["slug"] for b in call(api, BRANCHES, staff)])
    equal("Erişim kaldırma durumu", "disabled", change(api, manager, updated, "disable")["user"]["status"])
    equal("Aynı JWT ile erişim kaldırılmış", [], call(api, BRANCHES, staff))
    call(api, BRANCHES + "/3/inventory", staff, 404)
    call(api, BRANCHES + "/3/inventory/products", staff, 404, method="POST", body=PRODUCT | {"sku": "D09A-REVOKED"})
    equal("Kalıcı denetim", "invite|fixture-business-admin\nclaim|fixture-invited-staff\n"
          "assign|fixture-business-admin\ndisable|fixture-business-admin", db.sql("""
        SELECT action, actor FROM access_admin.audit WHERE action <> 'bootstrap' ORDER BY id
    """))
    equal("Saklanan davet değeri tek yönlü ve kullanımdan sonra silinmiş", "0", db.sql("""
        SELECT count(*) FROM access_admin.account WHERE status <> 'pending' AND invitation_hash IS NOT NULL
    """))


def bad_claim(db, api, provider, mode):
    manager = provider.jwt(BUSINESS_ADMIN)
    entry = invite(api, manager)
    token = person(provider)
    code = entry["code"]
    expected = 404
    if mode == "unverified":
        token = person(provider, verified=False)
        expected = 403
    elif mode == "string-true":
        token = person(provider, verified="true")
        expected = 403
    elif mode == "wrong-email":
        token = person(provider, email="baska@example.test")
    elif mode == "wrong-code":
        code = "0" * 64
    elif mode == "expired":
        db.sql("UPDATE access_admin.account SET invitation_expires_at = now() - interval '1 second' WHERE status='pending'",
               role=MIGRATION_ROLE)
    claim(api, token, code, expected)
    equal("Yetkisiz davet denemesi üyelik açmadı", [], call(api, BRANCHES, token))
    equal("Bağlanmış davet satırı sayısı", "0", db.sql("SELECT count(*) FROM access_admin.audit WHERE action = 'claim'"))


def renewal(db, api, provider):
    manager = provider.jwt(BUSINESS_ADMIN)
    staff = person(provider)
    first = invite(api, manager)
    second = change(api, manager, first["user"], "renew")
    equal("Davetin yeni sürümü", 2, second["user"]["version"])
    assert first["code"] != second["code"]
    claim(api, staff, first["code"], 404)
    claim(api, staff, second["code"])
    equal("Yenilenen davet bir üyelik açtı", ["demo"], [b["slug"] for b in call(api, BRANCHES, staff)])


def tenant_isolation(db, api, provider):
    manager = provider.jwt(BUSINESS_ADMIN)
    other = provider.jwt(OTHER_ADMIN)
    other_member = find_member(api, other, OTHER_ADMIN, BUSINESS_B)
    call(api, business(BUSINESS_B), manager, 404)
    call(api, business(), other, 404)
    invite(api, manager, tenant=BUSINESS_B, grants=access(assignment(2, "VIEWER")), status=404)
    invite(api, manager, grants=access(assignment(2, "STOCK")), status=404)
    assign(api, manager, other_member, access(assignment(1, "VIEWER")), status=404)
    change(api, manager, other_member, "disable", status=404)
    visible = find_member(api, manager, BUSINESS_ADMIN)
    assign(api, manager, visible, access(assignment(2, "VIEWER")), status=404)
    equal("B etkin yönetici ve şube üyeliği korunuyor", ["active", ["demo-b"]],
          [find_member(api, other, OTHER_ADMIN, BUSINESS_B)["status"], [b["slug"] for b in call(api, BRANCHES, other)]])
    equal("İzin dışı denemeler yazmadı", "0", db.sql("SELECT count(*) FROM access_admin.audit WHERE action <> 'bootstrap'"))
    equal("Uygulama rolü yönetim tablosunu doğrudan okuyamaz", 1,
          db.sql("SELECT 1 FROM access_admin.account", role=APP_ROLE, check=False).returncode)


def last_admin(db, api, provider, race=False):
    manager = provider.jwt(BUSINESS_ADMIN)
    first = find_member(api, manager, BUSINESS_ADMIN)
    if not race:
        equal("Tek etkin yönetici devre dışı bırakma", "last_admin",
              change(api, manager, first, "disable", status=409)["status"])
        equal("Tek etkin yöneticinin rolünü düşürme", "last_admin",
              assign(api, manager, first, access(assignment(1, "STOCK")), status=409)["status"])
        pending = invite(api, manager, "ikinci@example.test", grants=access(admin=True))
        equal("Bekleyen yönetici korumaya dahil edilmedi", "last_admin",
              change(api, manager, first, "disable", status=409)["status"])
        equal("Bekleyen yönetici etkili şube izni taşımıyor", "pending", pending["user"]["status"])
    else:
        invited = invite(api, manager, "ikinci@example.test", grants=access(admin=True))
        second_token = person(provider, "ikinci@example.test", subject=SECOND_ADMIN)
        claim(api, second_token, invited["code"])
        second = find_member(api, second_token, SECOND_ADMIN)
        barrier = Barrier(2)

        def revoke(token, user):
            barrier.wait(timeout=5)
            return change(api, token, user, "disable", status=None)

        with ThreadPoolExecutor(max_workers=2) as executor:
            first_result = executor.submit(revoke, manager, first)
            second_result = executor.submit(revoke, second_token, second)
            results = [first_result.result(), second_result.result()]
        equal("Eşzamanlı kendi erişimini kaldırma", [200, 409], sorted(code for code, _ in results))
        equal("Reddedilen işlem son yönetici korumasına takıldı", "last_admin", next(body for code, body in results if code == 409)["status"])
    equal("A’da kalan etkin İşletme Yöneticisi", "1", db.sql(f"""
        SELECT count(*) FROM access_admin.account WHERE business_id = '{BUSINESS_A}' AND business_admin AND status = 'active'
    """))


def scim(db, api, provider, status):
    manager = provider.jwt(BUSINESS_ADMIN)
    staff = person(provider)
    invited = invite(api, manager)
    expected = {201: "provider_processed", 403: "application_invite", 409: "provider_processed",
                500: "provider_unavailable"}[status]
    equal("Resmi SCIM taşıması sonucu", expected, invited["provisioning"])
    equal("SCIM yanıtından sonra üyelik henüz açılmadı", [], call(api, BRANCHES, staff))
    claim(api, staff, invited["code"])
    equal("Doğrulanmış JWT ve kod sonrası rol", ["demo"], [b["slug"] for b in call(api, BRANCHES, staff)])


BAD_CLAIMS = ("unverified", "string-true", "wrong-email", "wrong-code", "expired")
CASES = {
    "A09-MIGRATION[existing]": "Eski üyelik izinleri aynen korunur, görev yöneticisine otomatik terfi yok.",
    "A09-ADMIN": "İşletme yöneticisi A modüllerini ve yeni A şubesini açar. B kayıtları 404.",
    "A09-LIFECYCLE": "Davet, şubeye özel birleşik roller, şube değişikliği, denetim ve açık JWT ile erişim kaldırma.",
    "A09-ISOLATION": "Diğer işletmenin şubesine veya kullanıcısına rol atama 404. Yazım yok.",
    "A09-RENEW": "Kodu yenileme sürümü ilerletir, eski kod reddedilir.",
    "A09-LAST[single]": "Son aktif yöneticinin kaldırılması ve rol düşürmesi 409. Bekleyen davet sayılmaz.",
    "A09-LAST[concurrent]": "İki eşzamanlı erişim kaldırmada 200 ve 409. Bir etkin yönetici kalır.",
    **{f"A09-CLAIM[{mode}]": f"Davet bağlama reddedilir ve üyelik açılmaz ({mode})." for mode in BAD_CLAIMS},
    **{f"A09-SCIM[{status}]": f"Resmi SCIM taşıması {status}, üyelik için doğrulanmış kimlik şart." for status in (201, 403, 409, 500)},
}


def run(case):
    with tempfile.TemporaryDirectory(prefix="bkp-09a-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            if case == "A09-MIGRATION[existing]":
                return upgrade(db)
            db.migrate()
            fixture(db)
            mode = case.partition("[")[2][:-1]
            scim_status = int(mode) if case.startswith("A09-SCIM") else None
            with api_host(db, scim_status) as (api, provider):
                if scim_status:
                    return scim(db, api, provider, scim_status)
                if case.startswith("A09-CLAIM"):
                    return bad_claim(db, api, provider, mode)
                if case.startswith("A09-LAST"):
                    return last_admin(db, api, provider, race=mode == "concurrent")
                return {"A09-ADMIN": manager_modules, "A09-LIFECYCLE": lifecycle, "A09-ISOLATION": tenant_isolation,
                        "A09-RENEW": renewal}[case](db, api, provider)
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
