"""Isolated OIDC sign-in fixture and temporary PostgreSQL data for panel acceptance."""

import argparse
from select import select
import base64
import hashlib
import hmac
import html
import json
import os
import secrets
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlencode, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integration"))
from postgres_pricing import API, ROOT, TESTS, BUSINESS_A, BUSINESS_B, Blocked, Cluster, utc_now

sys.path.insert(0, str(ROOT / "scripts"))
from local_ports import API_PORT, WEB_PORT, PortConflict, ensure_bind, prepare_ports
from store_day_samples import seed_store_day_samples
from document_samples import seed_document_samples
from retail_samples import seed_retail_samples


AUDIENCE = "bilsoft-panel-fixture"
BUSINESS_ADMIN = "fixture-business-admin"
DEMO_EMAIL = "yonetici@bilsoft.example"
DEMO_PASSWORD = "demo123"  # Local fixture only.
ACCOUNTS = {
    "fixture-a": "A · Makas yöneticisi",
    "fixture-a-viewer": "A · Salt okuma",
    "fixture-b": "B · Makas yöneticisi",
    "fixture-short": "A · Kısa oturum",
    "fixture-none": "Şube üyeliği olmayan hesap",
    "fixture-stock": "A · Stok görevlisi",
    "fixture-cashier": "A · Kasiyer",
    "fixture-cash-manager": "A · Şube yöneticisi",
}


def free_port():
    with socket.socket() as selector:
        selector.bind(("127.0.0.1", 0))
        return selector.getsockname()[1]


def base64url(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=")


class PanelProvider:
    def __init__(self, directory, web_url, short_lifetime, *, roles=False, store_day=False, demo_login=False):
        self.web_url = web_url
        self.callback = web_url + "/api/panel/callback"
        self.short_lifetime = short_lifetime
        self.roles = roles
        self.store_day = store_day
        self.demo_password = DEMO_PASSWORD if demo_login else None
        self.key = secrets.token_bytes(32)
        self.requests = {}
        self.codes = {}
        self.directory = Path(directory)
        self.cert = self.directory / "panel-fixture.crt"

    def jwt(self, subject, lifetime=600, audience=AUDIENCE):
        claims = {"iss": self.issuer, "aud": audience, "sub": subject, "exp": int(time.time()) + lifetime}
        payload = base64url(json.dumps(claims).encode())
        unsigned = b"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9." + payload
        return (unsigned + b"." + base64url(hmac.digest(self.key, unsigned, "sha256"))).decode()

    @contextmanager
    def serve(self):
        with ThreadingHTTPServer(("127.0.0.1", 0), ProviderHandler) as server:
            self.issuer = f"{'http' if self.store_day else 'https'}://127.0.0.1:{server.server_port}"
            server.fixture = self
            if not self.store_day:
                server.socket = self.tls_context().wrap_socket(server.socket, server_side=True)
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                yield self
            finally:
                server.shutdown()
                thread.join()

    def tls_context(self):
        key_file = self.directory / "panel-fixture.key"
        config = self.directory / "panel-fixture.conf"
        config.write_text("""[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = 127.0.0.1
[ext]
basicConstraints = critical,CA:TRUE
subjectAltName = IP:127.0.0.1
""")
        subprocess.run(("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-config", str(config), "-keyout", str(key_file), "-out", str(self.cert)),
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(self.cert, key_file)
        return tls


class ProviderHandler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, body=b"", mime="application/json", location=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        if location:
            self.send_header("Location", location)
        self.end_headers()
        self.wfile.write(body)

    @property
    def fixture(self):
        return self.server.fixture

    def authorization_fields(self, url):
        fields = {key: values[0] for key, values in parse_qs(url.query).items()}
        if (fields.get("client_id") == AUDIENCE and fields.get("redirect_uri") == self.fixture.callback and
                fields.get("response_type") == "code" and fields.get("code_challenge_method") == "S256" and
                fields.get("prompt") == "login" and fields.get("state") and fields.get("code_challenge")):
            return fields

    def issue_code(self, subject, challenge):
        code = secrets.token_urlsafe(32)
        self.fixture.codes[code] = (subject, challenge, time.monotonic())
        return code

    def do_GET(self):
        url = urlsplit(self.path)
        fixture = self.fixture
        if url.path == "/.well-known/openid-configuration":
            self.reply(200, json.dumps({
                "issuer": fixture.issuer,
                "authorization_endpoint": fixture.issuer + "/authorize",
                "token_endpoint": fixture.issuer + "/token",
            }).encode())
        elif url.path == "/authorize":
            if fixture.demo_password is not None:
                self.reply(405)
                return
            fields = self.authorization_fields(url)
            if not fields:
                self.reply(400)
                return
            transaction = secrets.token_urlsafe(24)
            fixture.requests[transaction] = fields
            accounts = {BUSINESS_ADMIN: "İşletme Yöneticisi"} if fixture.roles else ACCOUNTS
            options = "".join(
                f'<p><button name="subject" value="{subject}">{html.escape(label)}</button></p>'
                for subject, label in accounts.items()
            )
            self.reply(200, f"""<!doctype html><html lang="tr"><meta charset="utf-8">
<title>Sentetik kimlik sağlayıcısı</title><h1>Sentetik kimlik sağlayıcısı</h1>
<form method="post" action="/accounts">
<input type="hidden" name="transaction" value="{transaction}">{options}</form></html>""".encode(),
                       "text/html; charset=utf-8")
        else:
            self.reply(404)

    def do_POST(self):
        url = urlsplit(self.path)
        fields = {key: values[0] for key, values in parse_qs(
            self.rfile.read(int(self.headers["Content-Length"])).decode()).items()}
        fixture = self.fixture
        if url.path == "/authorize" and fixture.demo_password is not None:
            authorization = self.authorization_fields(url)
            if not authorization:
                self.reply(400)
                return
            email_matches = hmac.compare_digest(fields.get("email", "").encode(), DEMO_EMAIL.encode())
            password_matches = hmac.compare_digest(fields.get("password", "").encode(), fixture.demo_password.encode())
            if not (email_matches and password_matches):
                self.reply(401)
                return
            code = self.issue_code(BUSINESS_ADMIN, authorization["code_challenge"])
            self.reply(200, json.dumps({"code": code}).encode())
        elif self.path == "/accounts":
            if fixture.demo_password is not None:
                self.reply(405)
                return
            transaction = fixture.requests.pop(fields.get("transaction"), None)
            subject = fields.get("subject")
            accounts = (BUSINESS_ADMIN,) if fixture.roles else ACCOUNTS
            if not transaction or subject not in accounts:
                self.reply(400)
                return
            code = self.issue_code(subject, transaction["code_challenge"])
            self.reply(303, location=fixture.callback + "?" + urlencode({
                "code": code, "state": transaction["state"], "iss": fixture.issuer,
            }))
        elif self.path == "/token":
            entry = fixture.codes.pop(fields.get("code"), None)
            verifier = fields.get("code_verifier", "")
            challenge = base64url(hashlib.sha256(verifier.encode()).digest()).decode()
            if (not entry or fields.get("grant_type") != "authorization_code" or
                    fields.get("client_id") != AUDIENCE or fields.get("redirect_uri") != fixture.callback or
                    challenge != entry[1] or time.monotonic() - entry[2] > 60):
                self.reply(400)
                return
            subject = entry[0]
            lifetime = fixture.short_lifetime if subject == "fixture-short" else 3600
            self.reply(200, json.dumps({
                "access_token": fixture.jwt(subject, lifetime), "token_type": "Bearer", "expires_in": lifetime,
            }).encode())
        else:
            self.reply(404)


@contextmanager
def panel_fixture(directory, web_server, *, production_api=False, ports=None, market=False, roles=False,
                  store_day=False, documents=False, retail_clock=None, demo_login=False):
    if demo_login and production_api:
        raise ValueError("E-posta ve parolalı demo girişi test hostu gerektirir.")
    store_day = store_day or demo_login
    if not API.is_file() or (not production_api and not TESTS.is_file()) or not (ROOT / "src/web/.next/BUILD_ID").is_file():
        raise Blocked("Release API, test hostu ve Next.js üretim derlemeleri gerekli.")
    db = Cluster(directory)
    web_port, api_port = ports if ports is not None else (free_port(), 0)
    web_origin = f"http://127.0.0.1:{web_port}"
    db.initialize()
    db.start()
    try:
        db.create_database()
        db.migrate()
        db.seed_branches()
        db.sql(f"""
            INSERT INTO pricing.branch VALUES (3, '{BUSINESS_A}', 'demo-a-ek');
            INSERT INTO pricing.price_rule (branch_id, version, spread) VALUES (3, 1, 0.03);
            """, role="bilsoft_migration")
        if not (roles or store_day):
            db.file("tests/integration/branch_memberships.sql", "bilsoft_migration")
            db.sql(f"""
                INSERT INTO pricing.branch_membership
                    (subject, branch_id, can_manage_price_rule, can_write_catalog, can_receive_stock) VALUES
                    ('fixture-a', 3, true, true, true),
                    ('fixture-short', 1, true, false, false),
                    ('fixture-stock', 1, false, true, true);
                UPDATE pricing.branch_membership SET can_write_catalog = true, can_receive_stock = true
                    WHERE subject IN ('fixture-a', 'fixture-b');
                INSERT INTO pricing.branch_membership
                    (subject, branch_id, can_open_cash, can_write_cash_movement, can_close_cash, can_create_sale, can_return_sale)
                    VALUES ('fixture-cashier', 1, true, true, false, true, false),
                           ('fixture-cash-manager', 1, true, true, true, true, true);
                UPDATE pricing.branch_membership SET can_open_cash = true, can_write_cash_movement = true,
                    can_close_cash = true, can_create_sale = true, can_return_sale = true
                    WHERE subject IN ('fixture-a', 'fixture-b');
                UPDATE pricing.branch_membership SET can_manage_accounts = true,
                    can_manage_purchases = true, can_collect_receivables = true
                    WHERE subject IN ('fixture-a', 'fixture-b', 'fixture-cash-manager') AND branch_id IN (1, 2);
                UPDATE pricing.branch_membership SET can_collect_receivables = true
                    WHERE subject = 'fixture-cashier' AND branch_id = 1;
                UPDATE pricing.branch_membership SET can_write_catalog = true, can_receive_stock = true
                    WHERE subject = 'fixture-cash-manager' AND branch_id = 1;
                UPDATE pricing.branch_membership SET can_buy_gold = true, can_exchange_gold = true, can_manage_gold = true
                    WHERE subject IN ('fixture-a', 'fixture-b', 'fixture-cash-manager') AND branch_id IN (1, 2);
                UPDATE pricing.branch_membership SET can_buy_gold = true, can_exchange_gold = true
                    WHERE subject = 'fixture-cashier' AND branch_id = 1;
                """, role="bilsoft_migration")
        if roles or store_day:
            db.sql(f"""
                SELECT access_admin.import_legacy_memberships();
                SELECT access_admin.bootstrap_business_admin('{BUSINESS_A}', '{BUSINESS_ADMIN}');
                """, role="bilsoft_migration")
        if demo_login:
            db.sql(f"""
                UPDATE access_admin.account SET email = '{DEMO_EMAIL}'
                WHERE business_id = '{BUSINESS_A}' AND subject = '{BUSINESS_ADMIN}';
                """, role="bilsoft_migration")
        with PanelProvider(directory, web_origin, short_lifetime=20 if ports else 8,
                           roles=roles or store_day, store_day=store_day, demo_login=demo_login).serve() as provider:
            db.env.update(
                PanelFixture__Issuer=provider.issuer,
                PanelFixture__SigningKey=base64.b64encode(provider.key).decode(),
                PanelFixture__ApiUrl=f"http://127.0.0.1:{api_port}",
            )
            if documents:
                db.env.update(Documents__SyntheticEnabled="true", Documents__SyntheticScenario=os.environ.get("PANEL_SYNTHETIC_DOCUMENT_SCENARIO", "timeout-after-send"))
            if retail_clock is not None:
                db.env["PanelFixture__RetailClockFile"] = str(retail_clock)
            if market:
                db.env.update(PanelFixture__MarketDirectory=str(directory),
                              JewelleryPrices__XAU_QUARTER__Approved="true",
                              JewelleryPrices__XAU_QUARTER__BuyDiscountTry="50",
                              JewelleryPrices__XAU_QUARTER__SellPremiumTry="100")
            web_env = {
                "PANEL_ORIGIN": web_origin, "PANEL_OIDC_ISSUER": provider.issuer,
                "PANEL_OIDC_CLIENT_ID": AUDIENCE, "PANEL_OIDC_CLIENT_SECRET": "",
                "PANEL_OIDC_SCOPE": "openid", "PANEL_OIDC_RESOURCE": "",
                "PANEL_FIXTURE_LOOPBACK": "1" if store_day else "0",
                "PANEL_FIXTURE_CREDENTIAL_LOGIN": "1" if demo_login else "0",
            }
            if not store_day:
                web_env["NODE_EXTRA_CA_CERTS"] = str(provider.cert)
            if not market:
                refresh_gold_buy(db)
            with db.api(panel_fixture=not production_api) as (api, _), web_server(
                directory, api, port=web_port, extra_env=web_env
            ) as web:
                yield db, provider, api, web
    finally:
        db.control("stop", check=False)


def refresh_gold_buy(db):
    db.sql("""
        INSERT INTO pricing.market_quote (branch_id, symbol, direction, amount, observed_at, received_at)
        VALUES (1, 'XAU_FINE_GRAM', 'BUY', 800, now(), now())
        ON CONFLICT (branch_id, symbol, direction) DO UPDATE
        SET observed_at = EXCLUDED.observed_at, received_at = EXCLUDED.received_at,
            version = market_quote.version + 1
        """, role="bilsoft_migration")


def refresh_commerce_rates(db):
    db.sql("""
        INSERT INTO pricing.market_quote (branch_id, symbol, direction, amount, observed_at, received_at)
        SELECT 1, symbol, direction, amount, now() - interval '1 second', now()
        FROM (VALUES ('USD_TRY', 'BUY', 34.00), ('USD_TRY', 'SELL', 35.00),
                     ('EUR_TRY', 'BUY', 37.00), ('EUR_TRY', 'SELL', 38.00)) AS rates(symbol, direction, amount)
        ON CONFLICT (branch_id, symbol, direction) DO UPDATE
        SET amount = EXCLUDED.amount, observed_at = EXCLUDED.observed_at, received_at = EXCLUDED.received_at,
            version = market_quote.version + 1
        """, role="bilsoft_migration")


def refresh_manual_rates(db, market=False, payments=False):
    if not market:
        refresh_gold_buy(db)
    if payments:
        refresh_commerce_rates(db)
    branches = ((BUSINESS_A, 1, 5000), (BUSINESS_B, 2, 6000))
    for business, branch, amount in branches[1:] if market else branches:
        result = db.run(*db.operator("rate", business, branch, amount, utc_now(-1)))
        response = json.loads(result.stdout)
        print(f"Sentetik kur yenilendi · şube {branch} · yayın v{response['publicationVersion']}", flush=True)


def pilot_rates(db):
    """Drive the existing local operator with an optional console source switch."""
    print("Pilot kur komutları: guncelle (5100 ham), duraklat, baslat. Ctrl+C oturumu kapatır.", flush=True)
    active, amount = True, 5000
    interactive = sys.stdin.isatty()
    while True:
        if not interactive:
            time.sleep(35)
        elif select([sys.stdin], [], [], 35)[0]:
            line = sys.stdin.readline()
            if not line:
                interactive = False
                continue
            command = line.strip()
            if command == "duraklat":
                active = False
                print("Sentetik kur kaynağı duraklatıldı.", flush=True)
                continue
            if command == "guncelle":
                amount = 5100
                active = True
            elif command == "baslat":
                active = True
            else:
                continue
        if active:
            refresh_commerce_rates(db)
            db.run(*db.operator("rate", BUSINESS_A, 1, amount, utc_now(-1)))
            print(f"Pilot sentetik XAU kaynağı yenilendi · {amount} ham TL", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--manual", action="store_true")
    mode.add_argument("--samples", action="store_true", help="Boş 3000/5080 portlarında beşer sentetik alım, satış ve iade")
    mode.add_argument("--retail-demo", action="store_true", help="İki şubeli, dört aylık dolu kuyumcu demosu")
    mode.add_argument("--check-retail-demo", action="store_true", help="Dolu demoyu ayrı ortamda doldurur ve raporları doğrular")
    mode.add_argument("--demo-login", action="store_true", help="3000 ve 5080 portlarında e-posta ve parolalı yönetici girişi")
    parser.add_argument("--market", action="store_true", help="09 sentetik çok kalemli kur senaryosu")
    parser.add_argument("--roles", action="store_true", help="Tek İşletme Yöneticisi")
    parser.add_argument("--store-day", action="store_true", help="09B mağaza günü ve normal Chrome girişi")
    parser.add_argument("--payments", action="store_true", help="10 sentetik ödeme kurları ve normal Chrome girişi")
    parser.add_argument("--documents", action="store_true", help="11 sentetik e-belge ve normal Chrome girişi")
    parser.add_argument("--pilot", action="store_true", help="Temiz tek yönetici, sentetik e-belge ve duraklatılabilir sentetik kur")
    args = parser.parse_args()
    if args.pilot and not args.manual:
        parser.error("--pilot için --manual gerekli")
    retail = args.retail_demo or args.check_retail_demo
    store_day = args.store_day or args.samples or args.payments or args.documents or args.pilot or retail or args.demo_login
    from run_price_screens import web_server

    try:
        ports = None if args.check_retail_demo else (WEB_PORT, API_PORT)
        if ports is not None:
            if args.samples or args.demo_login:
                for port in ports:
                    ensure_bind(port)
            else:
                prepare_ports(ports)
        with tempfile.TemporaryDirectory(prefix="bkp-panel-", dir="/tmp") as directory:
            retail_clock = Path(directory) / "retail-clock" if retail else None
            if retail:
                retail_clock.write_text("system", encoding="utf-8")
            with panel_fixture(directory, web_server, ports=ports, market=args.market, roles=args.roles,
                               store_day=store_day, documents=args.documents or args.pilot or retail,
                               retail_clock=retail_clock, demo_login=args.demo_login) as (db, provider, api, web):
                if retail:
                    seed_retail_samples(api, provider.jwt(BUSINESS_ADMIN, lifetime=3600), retail_clock, db)
                    if args.check_retail_demo:
                        sys.exit(0)
                if args.samples:
                    seed_store_day_samples(api, provider.jwt(BUSINESS_ADMIN))
                refresh_manual_rates(db, args.market, args.payments or args.documents or args.pilot or retail)
                if args.documents:
                    paths = seed_document_samples(api, provider.jwt(BUSINESS_ADMIN))
                    print(f"Karma satış {web}{paths['sale']}\nİkinci satış {web}{paths['single']}\n"
                          f"Tedarikçi alımı ve ödeme {web}{paths['purchase']}", flush=True)
                panel = "/belgeler" if args.documents else "/odemeler" if args.payments else "" if store_day else "/kullanicilar" if args.roles else "/fiyatlar" if args.market else "/altin"
                print(f"Panel {web}/panel{panel}\nTV {web}/tv\nVitrin {web}/vitrin\nAPI {api}\nSentetik sağlayıcı {provider.issuer}\n"
                      "Durdurmak için Ctrl+C.", flush=True)
                if args.demo_login:
                    print(f"Demo e-postası: {DEMO_EMAIL}\nDemo parolası: {provider.demo_password}", flush=True)
                if args.pilot:
                    pilot_rates(db)
                while True:
                    time.sleep(35)
                    refresh_manual_rates(db, args.market, args.payments or args.documents or args.pilot or retail)
    except PortConflict as error:
        print(error, file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("Geçici panel test ortamı kapatıldı.", flush=True)
