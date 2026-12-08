"""Isolated HTTPS sign-in fixture and temporary PostgreSQL data for panel acceptance."""

import argparse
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
from local_ports import API_PORT, WEB_PORT, PortConflict, prepare_ports


AUDIENCE = "bilsoft-panel-fixture"
BUSINESS_ADMIN = "fixture-business-admin"
INVITED_SUBJECT = "fixture-invited-staff"
INVITED_EMAIL = "personel@example.test"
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
    def __init__(self, directory, web_url, short_lifetime, *, roles=False):
        self.web_url = web_url
        self.callback = web_url + "/api/panel/callback"
        self.short_lifetime = short_lifetime
        self.roles = roles
        self.key = secrets.token_bytes(32)
        self.requests = {}
        self.codes = {}
        self.directory = Path(directory)
        self.cert = self.directory / "panel-fixture.crt"

    def jwt(self, subject, lifetime=600, audience=AUDIENCE, *, email=None, email_verified=None):
        claims = {"iss": self.issuer, "aud": audience, "sub": subject, "exp": int(time.time()) + lifetime}
        if email is not None:
            claims["email"] = email
        if email_verified is not None:
            claims["email_verified"] = email_verified
        payload = base64url(json.dumps(claims).encode())
        unsigned = b"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9." + payload
        return (unsigned + b"." + base64url(hmac.digest(self.key, unsigned, "sha256"))).decode()

    @contextmanager
    def serve(self):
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
        with ThreadingHTTPServer(("127.0.0.1", 0), ProviderHandler) as server:
            self.issuer = f"https://127.0.0.1:{server.server_port}"
            server.fixture = self
            server.socket = tls.wrap_socket(server.socket, server_side=True)
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                yield self
            finally:
                server.shutdown()
                thread.join()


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
            fields = {key: values[0] for key, values in parse_qs(url.query).items()}
            if (fields.get("client_id") != AUDIENCE or fields.get("redirect_uri") != fixture.callback or
                    fields.get("response_type") != "code" or fields.get("code_challenge_method") != "S256" or
                    fields.get("prompt") != "login" or not fields.get("state") or not fields.get("code_challenge")):
                self.reply(400)
                return
            transaction = secrets.token_urlsafe(24)
            fixture.requests[transaction] = fields
            accounts = {BUSINESS_ADMIN: "İşletme Yöneticisi"} if fixture.roles else ACCOUNTS
            options = "".join(
                f'<p><button name="subject" value="{subject}">{html.escape(label)}</button></p>'
                for subject, label in accounts.items()
            )
            staff = f"""<details><summary>Davetli personel girişi</summary>
<form method="post" action="/accounts">
<input type="hidden" name="transaction" value="{transaction}">
<p><label for="staff-email">Davetli e-posta adresi</label>
<input id="staff-email" name="email" type="email" required></p>
<p><button type="submit">Davetli olarak giriş yap</button></p>
</form></details>""" if fixture.roles else ""
            self.reply(200, f"""<!doctype html><html lang="tr"><meta charset="utf-8">
<title>Sentetik kimlik sağlayıcısı</title><h1>Sentetik kimlik sağlayıcısı</h1>
<form method="post" action="/accounts">
<input type="hidden" name="transaction" value="{transaction}">{options}</form>{staff}</html>""".encode(),
                       "text/html; charset=utf-8")
        else:
            self.reply(404)

    def do_POST(self):
        fields = {key: values[0] for key, values in parse_qs(
            self.rfile.read(int(self.headers["Content-Length"])).decode()).items()}
        fixture = self.fixture
        if self.path == "/accounts":
            transaction = fixture.requests.pop(fields.get("transaction"), None)
            subject = fields.get("subject")
            accounts = (BUSINESS_ADMIN,) if fixture.roles else ACCOUNTS
            if fixture.roles and fields.get("email", "").strip().lower() == INVITED_EMAIL:
                subject = INVITED_SUBJECT
                accounts = (INVITED_SUBJECT,)
            if not transaction or subject not in accounts:
                self.reply(400)
                return
            code = secrets.token_urlsafe(32)
            fixture.codes[code] = (subject, transaction["code_challenge"], time.monotonic())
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
            identity = {"email": INVITED_EMAIL, "email_verified": True} if subject == INVITED_SUBJECT else {}
            self.reply(200, json.dumps({
                "access_token": fixture.jwt(subject, lifetime, **identity), "token_type": "Bearer", "expires_in": lifetime,
            }).encode())
        else:
            self.reply(404)


@contextmanager
def panel_fixture(directory, web_server, *, production_api=False, manual=False, market=False, roles=False):
    if not API.is_file() or (not production_api and not TESTS.is_file()) or not (ROOT / "src/web/.next/BUILD_ID").is_file():
        raise Blocked("Release API, test hostu ve Next.js üretim derlemeleri gerekli.")
    db = Cluster(directory)
    web_port = WEB_PORT if manual else free_port()
    web_origin = f"http://127.0.0.1:{web_port}"
    db.initialize()
    db.start()
    try:
        db.create_database()
        db.migrate()
        db.seed_branches()
        db.file("tests/integration/branch_memberships.sql", "bilsoft_migration")
        db.sql(f"""
            INSERT INTO pricing.branch VALUES (3, '{BUSINESS_A}', 'demo-a-ek');
            INSERT INTO pricing.price_rule (branch_id, version, spread) VALUES (3, 1, 0.03);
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
        if roles:
            db.sql(f"""
                SELECT access_admin.import_legacy_memberships();
                SELECT access_admin.bootstrap_business_admin('{BUSINESS_A}', '{BUSINESS_ADMIN}');
                """, role="bilsoft_migration")
        with PanelProvider(directory, web_origin, short_lifetime=20 if manual else 8, roles=roles).serve() as provider:
            db.env.update(
                GoldTrade__PurchasePriceTryPerFineGram="800.00",
                PanelFixture__Issuer=provider.issuer,
                PanelFixture__SigningKey=base64.b64encode(provider.key).decode(),
                PanelFixture__ApiUrl=f"http://127.0.0.1:{API_PORT}" if manual else "http://127.0.0.1:0",
            )
            if market:
                db.env.update(PanelFixture__MarketDirectory=str(directory),
                              JewelleryPrices__XAU_QUARTER__Approved="true",
                              JewelleryPrices__XAU_QUARTER__BuyDiscountTry="50",
                              JewelleryPrices__XAU_QUARTER__SellPremiumTry="100")
            web_env = {
                "PANEL_ORIGIN": web_origin, "PANEL_OIDC_ISSUER": provider.issuer,
                "PANEL_OIDC_CLIENT_ID": AUDIENCE, "PANEL_OIDC_CLIENT_SECRET": "",
                "PANEL_OIDC_SCOPE": "openid email" if roles else "openid", "PANEL_OIDC_RESOURCE": "",
                "NODE_EXTRA_CA_CERTS": str(provider.cert),
            }
            with db.api(panel_fixture=not production_api) as (api, _), web_server(
                directory, api, port=web_port, extra_env=web_env
            ) as web:
                yield db, provider, api, web
    finally:
        db.control("stop", check=False)


def refresh_manual_rates(db, market=False):
    branches = ((BUSINESS_A, 1, 5000), (BUSINESS_B, 2, 6000))
    for business, branch, amount in branches[1:] if market else branches:
        result = db.run(*db.operator("rate", business, branch, amount, utc_now(-1)))
        response = json.loads(result.stdout)
        print(f"Sentetik kur yenilendi · şube {branch} · yayın v{response['publicationVersion']}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manual", action="store_true", required=True)
    parser.add_argument("--market", action="store_true", help="09 sentetik çok kalemli kur senaryosu")
    parser.add_argument("--roles", action="store_true", help="09A tek işletme yöneticisi ve davetli personel")
    args = parser.parse_args()
    from run_price_screens import web_server

    try:
        prepare_ports((WEB_PORT, API_PORT))
        with tempfile.TemporaryDirectory(prefix="bkp-panel-", dir="/tmp") as directory:
            with panel_fixture(directory, web_server, manual=True, market=args.market, roles=args.roles) as (db, provider, api, web):
                refresh_manual_rates(db, args.market)
                panel = "kullanicilar" if args.roles else "fiyatlar" if args.market else "altin"
                print(f"Panel {web}/panel/{panel}\nTV {web}/tv\nVitrin {web}/vitrin\nAPI {api}\nSentetik sağlayıcı {provider.issuer}\n"
                      "Durdurmak için Ctrl+C.", flush=True)
                while True:
                    time.sleep(35)
                    refresh_manual_rates(db, args.market)
    except PortConflict as error:
        print(error, file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("Geçici panel test ortamı kapatıldı.", flush=True)
