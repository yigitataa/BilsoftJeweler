"""Opt-in live GoldAPI acceptance. Uses a temporary loopback API and at most one request per pair."""

import os
import re
import socket
import sys
import tempfile
import time
from pathlib import Path

from postgres_market import market, GOLD, SILVER, USD, EUR
from postgres_pricing import API, BUSINESS_A, ROOT, Blocked, Cluster


def setting(name, default=None):
    if name in os.environ:
        return os.environ[name]
    file = ROOT / ".env"
    if file.is_file():
        for line in file.read_text().splitlines():
            key, separator, value = line.removeprefix("export ").partition("=")
            if separator and key.strip() == name:
                return value.strip().strip('"\'')
    return default


def acceptance():
    if not API.is_file():
        raise Blocked("Release API derlemesi gerekli.")
    key = setting("GoldApi__ApiKey")
    if not key:
        raise Blocked("Yerel sağlayıcı anahtarı eksik.")
    budget = setting("GoldApi__MaxRequestsPerRun", "5")
    if not budget.isdecimal():
        raise Blocked("Mevcut sağlayıcı istek bütçesi geçersiz.")
    budget = min(int(budget) or 4, 4)
    try:
        socket.getaddrinfo("www.goldapi.io", 443, type=socket.SOCK_STREAM)
    except OSError as error:
        raise Blocked("Sağlayıcı DNS çözümlemesi kullanılamıyor. HTTP isteği gönderilmedi.") from error

    with tempfile.TemporaryDirectory(prefix="bkp-live-09-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            db.migrate()
            db.seed_branches()
            db.env.update(
                GoldApi__ApiKey=key, GoldApi__BusinessId=BUSINESS_A, GoldApi__BranchId="1",
                GoldApi__PollIntervalSeconds="60", GoldApi__MaxRequestsPerRun=str(budget),
                GoldApi__EnableAdditionalPairs="true",
                **{"Logging__LogLevel__Bilsoft.Kuyumculuk.Api.Pricing.GoldApiFeed": "Debug"},
            )
            print(f"Üretim GoldApiFeed ve geçici PostgreSQL · mevcut bütçe içinde en çok {budget} HTTP isteği",
                  flush=True)
            with db.api() as (api, _):
                logfile = Path(directory) / "api.log"
                complete = ("GoldAPI request limit", "GoldAPI polling stopped", "GoldAPI has no remaining")
                until = time.monotonic() + 44
                while time.monotonic() < until and not any(marker in logfile.read_text() for marker in complete):
                    time.sleep(.25)
                output = logfile.read_text()
                if key in output:
                    raise AssertionError("Sağlayıcı anahtarı API kaydında bulundu. Kaydın içeriği bastırılmadı.")
                requests = re.findall(r"GoldAPI requesting ((?:price|rates)/[A-Z]+/TRY)\.", output)
                print(f"HTTP istek denemeleri {len(requests)}/{budget} · {', '.join(requests)}", flush=True)
                if not requests or len(requests) != len(set(requests)) or len(requests) > budget:
                    raise AssertionError("Sağlayıcı istek sınırı veya 1 istek/çift koşulu sağlanmadı.")
                for diagnostic in re.findall(
                    r"GoldAPI (?:[a-z]+/[A-Z]+/TRY (?:returned HTTP \d+|refresh failed \([A-Za-z]+\))"
                    r"|returned an unusable [A-Za-z0-9/ -]+)\.", output
                ):
                    print(diagnostic, flush=True)
                prices = market(api)["prices"]
                required = [p for p in prices if p["symbol"] in (GOLD, SILVER, USD, EUR)]
                for price in required:
                    print(price["symbol"], price["direction"], price["status"], price["source"],
                          price["observedAt"], flush=True)
                if any(p["status"] != "FRESH" for p in required):
                    raise Blocked("Gerçek sağlayıcı sekiz yön için taze, doğrulanmış veri teslim etmedi.")
        finally:
            db.control("stop", check=False)


if __name__ == "__main__":
    print("R09-LIVE[production] | Beklenen dört paritede taze yönler ve sınırlı istek sayısı", flush=True)
    try:
        acceptance()
    except Blocked as error:
        print(f"R09-LIVE[production] | Bloke | {error}", file=sys.stderr)
        sys.exit(77)
    print("R09-LIVE[production] | Geçti", flush=True)
