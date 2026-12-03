"""Run an isolated production API, PostgreSQL and Next.js build for a Playwright case."""

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

# PostgreSQL ve Kestrel kurulumunu entegrasyon koşucusundan kullan.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integration"))
from postgres_pricing import API, ROOT, Blocked, Cluster, equal, http, utc_now, wait_for


# Katalog kimlikleri ve beklenen tarayıcı davranışları.
CASES = {
    "WEB-01": "TV ve vitrin aynı 5050.00 / v1 yayınını okur; REST aralığı yaklaşık 5 sn",
    "WEB-02": "Aynı snapshot, 5100.00 / v2; her ekran en geç 10 sn",
    "WEB-03": "Ağ kesikken 90 sn eşiğinde son veriyle STALE",
    "WEB-04[older-http]": "Gecikmiş v1, v2 görünümünü geri almaz",
    "WEB-04[reconnect]": "Ağ kesilince son veri korunur, dönüşte yeni yayın okunur",
    "WEB-05": "Snapshot yokken iki ekran 200 / UNAVAILABLE ve boş alanlar",
    "WEB-05[16x9]": "1920×1080 TV ekranında tutar/durum görünür, ekran görüntüsü alınır",
    "WEB-05[9x16]": "900×1600 vitrin ekranında tutar/durum görünür, ekran görüntüsü alınır",
    "S-03[playwright-failure]": "Kontrollü Playwright assertion hatası oluşur",
}


# Boş bir yerel port seçer, derlenmiş Next.js'i başlatır ve senaryo bitince süreci kapatır.
@contextmanager
def web_server(directory, api_url):
    with socket.socket() as port_selector:
        port_selector.bind(("127.0.0.1", 0))
        port = port_selector.getsockname()[1]

    web = ROOT / "src/web"
    url = f"http://127.0.0.1:{port}"
    with (Path(directory) / "web.log").open("w+") as log:
        env = os.environ | {"PRICING_API_URL": api_url, "NEXT_TELEMETRY_DISABLED": "1"}
        process = subprocess.Popen(
            ("node", "node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", str(port)),
            cwd=web, env=env, stdout=log, stderr=log,
        )

        # Sunucunun sağlıklı açıldığını HTTP 200 ile bekler. Süreç erken kapanırsa test hata verir.
        def ready():
            if process.poll() is not None:
                raise AssertionError(f"Next.js başlangıç çıkışı {process.returncode}")
            try:
                with urlopen(url, timeout=1) as response:
                    return response.status == 200
            except URLError:
                return False

        try:
            wait_for(ready, "Next.js üretim sunucusu")
            yield url
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            print(Path(log.name).read_text(), end="", flush=True)


# Her örnekte bağımsız ve sentetik DB, üretim API'si ve Next.js süreçlerini açıp Playwright'ı çağırır.
def run_case(case, evidence):
    if not API.is_file() or not (ROOT / "src/web/.next/BUILD_ID").is_file():
        raise Blocked("Release API ve Next.js üretim derlemeleri gerekli.")

    with tempfile.TemporaryDirectory(prefix="bkp-web-", dir="/tmp") as directory:
        db = Cluster(directory)
        db.initialize()
        db.start()
        try:
            db.create_database()
            db.migrate()
            db.seed_branches()
            with db.api() as (api, _), web_server(directory, api) as web:
                http(api, "/health/ready", 200, {"status": "ready"})
                # Kursuz örnekte snapshot ekleme. Çevrimdışı güncellik örneklerinde kaynak zamanını 90 saniye eşiğine yakın seç.
                if case != "WEB-05":
                    age = -78 if case in ("WEB-03", "WEB-04[reconnect]") else -1
                    db.seed_rate(observed=utc_now(age))
                env = db.env | {
                    "WEB_BASE_URL": web,
                    "WEB_API_URL": api,
                    "WEB_EVIDENCE_DIR": str(evidence),
                    "WEB_PRICE_API_DLL": str(API),
                }
                print("ASP.NET Core: Production Kestrel; fiyat deposu: PostgreSQL; sağlayıcı verisi: sentetik.",
                      flush=True)
                result = subprocess.run(
                    ("node", "tests/e2e/price_screens.mjs", case), cwd=ROOT, env=env, timeout=55,
                )
                # Makas senaryolarında ekran sonucu geçince kalıcı snapshot sayısını ve makas geçmişini de kontrol et.
                if result.returncode == 0 and case in ("WEB-02", "WEB-04[older-http]"):
                    equal("PostgreSQL snapshot sayısı ve makas geçmişi", "1|0.01,0.02", db.sql("""
                        SELECT (SELECT count(*) FROM pricing.rate_snapshot WHERE branch_id=1),
                               string_agg(spread::text, ',' ORDER BY version)
                        FROM pricing.price_rule WHERE branch_id=1
                        """))
                return result.returncode
        finally:
            db.control("stop", check=False)


# Senaryo çıkışını başarı, hata veya eksik önkoşul olarak yorumlar ve istenirse JSON raporu yazar.
if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=CASES)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    start = time.monotonic()
    evidence = args.evidence.resolve()
    print(f"{args.case} | Beklenen: {CASES[args.case]}", flush=True)
    try:
        code = run_case(args.case, evidence)
    except (Blocked, FileNotFoundError) as error:
        print(f"Bloke: {error}", file=sys.stderr)
        code = 2
    except (AssertionError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Kaldı: {error}", file=sys.stderr)
        code = 1
    status = "Geçti" if code == 0 else "Bloke" if code == 2 else "Kaldı"
    print(f"{args.case} | {status}", flush=True)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps({
            "name": args.case, "expected": CASES[args.case], "status": status, "exitCode": code,
            "durationSeconds": round(time.monotonic() - start, 3),
            "attachments": [os.path.relpath(path, args.report.parent) for path in sorted(evidence.glob("*"))],
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    sys.exit(code)
