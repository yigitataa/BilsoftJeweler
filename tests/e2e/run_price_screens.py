"""Run an isolated production API, PostgreSQL and Next.js build for a Playwright case."""

import argparse
import os
import socket
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integration"))
from postgres_pricing import API, ROOT, Blocked, Cluster, equal, http, utc_now, wait_for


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
                if result.returncode == 0 and case in ("WEB-02", "WEB-04[older-http]"):
                    equal("PostgreSQL snapshot sayısı ve makas geçmişi", "1|0.01,0.02", db.sql("""
                        SELECT (SELECT count(*) FROM pricing.rate_snapshot WHERE branch_id=1),
                               string_agg(spread::text, ',' ORDER BY version)
                        FROM pricing.price_rule WHERE branch_id=1
                        """))
                return result.returncode
        finally:
            db.control("stop", check=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=("WEB-01", "WEB-02", "WEB-03", "WEB-04[older-http]",
                                         "WEB-04[reconnect]", "WEB-05"))
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    try:
        sys.exit(run_case(args.case, args.evidence.resolve()))
    except (Blocked, FileNotFoundError) as error:
        print(f"Bloke: {error}", file=sys.stderr)
        sys.exit(2)
