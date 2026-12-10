"""Run the same ordered verification locally and in GitHub Actions."""

import argparse
import hashlib
import json
import os
import platform
import shlex
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path
from xml.etree import ElementTree
from zoneinfo import ZoneInfo


# Entegrasyon ve ekran koşucuları proje köküne göre bulunur. Ortak komut hem yerelde hem CI içinde aynı yolları kullanır.
ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "tests/integration"), str(ROOT / "tests/e2e")]
from postgres_pricing import CASES as DATABASE_CASES, Cluster
from postgres_inventory import CASES as INVENTORY_CASES
from postgres_cash import CASES as CASH_CASES
from postgres_sales import CASES as SALES_CASES
from postgres_accounts import CASES as ACCOUNT_CASES
from postgres_trade_documents import CASES as TRADE_DOCUMENT_CASES
from postgres_commerce_payments import CASES as COMMERCE_PAYMENT_CASES
from postgres_e_documents import CASES as E_DOCUMENT_CASES
from postgres_reports import CASES as REPORT_CASES
from postgres_gold import CASES as GOLD_TRADE_CASES
from postgres_stock_operations import CASES as STOCK_OPERATIONS_CASES
from postgres_workshop import CASES as WORKSHOP_CASES
from postgres_market import CASES as MARKET_CASES
from postgres_access import CASES as ACCESS_CASES
from run_price_screens import CASES as BROWSER_CASES, web_server


API_PROJECT = "src/api/Bilsoft.Kuyumculuk.Api.csproj"
TEST_PROJECT = "tests/Bilsoft.Kuyumculuk.PriceTests.csproj"
DATABASE = "tests/integration/postgres_pricing.py"
SMOKE = ("node", "--test", "tests/integration/live.test.mjs", "tests/e2e/home.test.mjs")
PYTHON = "python3"
TRX_NAMESPACE = "{http://microsoft.com/schemas/VisualStudio/TeamTest/2010}"


# Bir doğrulama denemesinin kaynak kimliğini, loglarını ve adım sonuçlarını taşır.
class Run:
    # Yeni kanıt dizini açar. Mevcut bir koşu dizini kabul edilmez.
    def __init__(self, output):
        self.output = output
        self.output.mkdir(parents=True, exist_ok=False)
        (self.output / "logs").mkdir()
        self.results = []
        self.env = os.environ | {"PYTHONDONTWRITEBYTECODE": "1", "NEXT_TELEMETRY_DISABLED": "1"}
        self.commit = os.environ.get("BILSOFT_SOURCE_COMMIT") or self.describe("git", "rev-parse", "HEAD")
        # Sürüm ayarları, CI tanımı ve kaynak dosyalarının özetleri bu koşunun değişiklik kümesini tanımlar.
        sources = [ROOT / name for name in ("global.json", ".nvmrc", ".env.example", "README.md", ".github/workflows/verify.yml")]
        for directory in ("db", "scripts", "src", "tests"):
            for base, folders, names in os.walk(ROOT / directory):
                folders[:] = [name for name in folders if name not in ("obj", "bin", "node_modules", ".next", "__pycache__")]
                sources.extend(Path(base, name) for name in names
                               if name != "next-env.d.ts" and not name.startswith((".env", ".DS_Store")))
        manifest = "".join(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.relative_to(ROOT)}\n"
                           for path in sorted(sources) if path.is_file())
        (self.output / "inputs.sha256").write_text(manifest, encoding="utf-8")
        self.change_set = hashlib.sha256(manifest.encode()).hexdigest()
        self.environment = " | ".join((platform.platform(), self.describe("dotnet", "--version"),
                                       self.describe("node", "--version"), self.describe("npm", "--version"),
                                       self.describe("psql", "--version")))

    # Ortam veya Git bilgisini dış komutla okur. Erişim hatasını kısa bir metinle kaydeder.
    def describe(self, *command):
        try:
            return subprocess.check_output(command, cwd=ROOT, env=self.env, text=True,
                                           stderr=subprocess.DEVNULL).strip()
        except (OSError, subprocess.CalledProcessError):
            return f"{command[0]} erişilemiyor"

    # Her adımdan sonra index.json dosyasını yeniden yazar. Böylece yarıda duran koşunun kayıtları da kalır.
    def record(self, result):
        self.results.append(result)
        index = self.output / "index.json"
        index.write_text(json.dumps(self.results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Komutu proje kökünde çalıştırır. Birleşik çıktı, süre, gerçek çıkış kodu ve varsa rapor yolu saklanır.
    def execute(self, name, *command, environment=None, blocked=(), report=None, expected_failure=False):
        path = self.output / "logs" / f"{name}.log"
        started = datetime.now(ZoneInfo("Europe/Istanbul")).isoformat(timespec="seconds")
        before = time.monotonic()
        text = shlex.join(command)
        with path.open("w", encoding="utf-8") as log:
            print(f"Komut {text}\nOrtam {self.environment}\nCommit {self.commit}\n"
                  f"Değişiklik kümesi SHA-256 {self.change_set}\nBaşlangıç {started}", file=log, flush=True)
            try:
                code = subprocess.run(command, cwd=ROOT, env=self.env | (environment or {}),
                                      stdout=log, stderr=subprocess.STDOUT).returncode
            except OSError as error:
                print(f"Süreç açılamadı ({error.strerror}).", file=log)
                code = None
            seconds = round(time.monotonic() - before, 3)
            print(f"Çıkış {code if code is not None else 'uygulanamaz'}\nSüre {seconds:.3f} sn", file=log)
        # Eksik önkoşul kodları Bloke olarak raporlanır. Başarılı komutun zorunlu raporu eksikse durum Kaldı olur.
        status = "Bloke" if code is None or code in blocked else "Geçti" if code == 0 else "Kaldı"
        if report and not report.is_file() and code == 0:
            status = "Kaldı"
        self.record({"id": name, "status": status, "command": text, "exitCode": code, "seconds": seconds,
                     "start": started, "commit": self.commit, "changeSet": self.change_set,
                     "environment": self.environment, "log": str(path.relative_to(self.output)),
                     "report": str(report.relative_to(self.output)) if report and report.is_file() else None})
        print(f"{name} | {status} | çıkış {code} | {seconds:.3f} sn | {path}", flush=True)
        return code == 1 and report.is_file() if expected_failure else status == "Geçti"

    # TRX sonucunu ayrıştırır ve seçilen koşuda tüm assertion sonuçlarının beklenen durumla eşleşmesini denetler.
    def dotnet(self, name, selector, *, expected_failure=False):
        report = self.output / "dotnet" / f"{name}.trx"
        ok = self.execute(name, "dotnet", "run", "--project", TEST_PROJECT, "-c", "Release", "--no-build", "--",
                          "--trx", str(report), selector, report=report, expected_failure=expected_failure)
        if ok:
            outcomes = ElementTree.parse(report).findall(f"{TRX_NAMESPACE}Results/{TRX_NAMESPACE}UnitTestResult")
            wanted = "Failed" if expected_failure else "Passed"
            ok = bool(outcomes) and all(result.get("outcome") == wanted for result in outcomes)
        return ok

    # Her Playwright kimliği için ayrı JSON, log ve ekran kanıtı yolunu kullanır.
    def browser(self, test_id, *, expected_failure=False):
        report = self.output / "playwright" / f"{test_id}.json"
        captures = self.output / "browser" / test_id
        return self.execute(test_id, PYTHON, "tests/e2e/run_price_screens.py", test_id, "--evidence", str(captures),
                            "--report", str(report), report=report, blocked=(2,), expected_failure=expected_failure)

    # Önkoşulu hazır olmayan adımları çıkış kodu ve süre olmadan kaydeder.
    def skip(self, names, reason):
        for name in names:
            self.record({"id": name, "status": "Çalıştırılmadı", "reason": reason, "exitCode": None, "seconds": None})
            print(f"{name} | Çalıştırılmadı | {reason}", flush=True)


# Kilitli bağımlılıkları ve derlemeleri hazırlar. Her test grubunu ihtiyaç duyduğu önkoşullara göre çalıştırır.
def verify(run, browser_dependencies):
    restore_api = run.execute("restore-api", "dotnet", "restore", API_PROJECT, "--locked-mode")
    restore_tests = run.execute("restore-tests", "dotnet", "restore", TEST_PROJECT, "--locked-mode")
    installed_web = run.execute("install-web", "npm", "--prefix", "src/web", "ci")
    migration = run.execute("migration", PYTHON, DATABASE, "migration", blocked=(77,))
    api = restore_api and run.execute("build-api", "dotnet", "build", API_PROJECT, "-c", "Release", "--no-restore")
    test_host = api and restore_tests and run.execute("build-tests", "dotnet", "build", TEST_PROJECT, "-c", "Release", "--no-restore")
    web = installed_web and run.execute("build-web", "npm", "--prefix", "src/web", "run", "build")
    for attempted, step in ((restore_api, "build-api"), (api and restore_tests, "build-tests"), (installed_web, "build-web")):
        if not attempted:
            run.skip([step], "Kilitli kurulum veya API derlemesi tamamlanmadı.")
    if api and web:
        smoke = run.execute("S-01", PYTHON, "-B", "tests/verify.py", "--smoke")
    else:
        run.skip(["S-01"], "API ve web derlemeleri gerekli.")
        smoke = False
    succeeded = all((restore_api, restore_tests, installed_web, migration, api, test_host, web, smoke))
    for name, selector in (("unit", "--unit"), ("api-demo", "--api")):
        if test_host:
            succeeded = run.dotnet(name, selector) and succeeded
        else:
            run.skip([name], "Test derlemesi gerekli.")
    # Yönetim testleri için test hostu gerekir. Kamu sözleşmesi ve doğrudan PostgreSQL kontrollerinde üretim API'si yeterlidir.
    api_cases = [test_id for test_id in DATABASE_CASES if test_id.startswith(("AUTH-", "API-"))]
    db_cases = [test_id for test_id in DATABASE_CASES if test_id not in ("migration", *api_cases)]
    for test_id in api_cases + db_cases:
        if migration and api and (test_host or test_id not in api_cases or test_id in ("AUTH-04", "API-02[postgres]")):
            succeeded = run.execute(test_id, PYTHON, DATABASE, test_id, blocked=(77,)) and succeeded
        else:
            run.skip([test_id], "Migration veya gerekli Release derlemesi tamamlanmadı.")
            succeeded = False

    for cases, script in ((INVENTORY_CASES, "postgres_inventory.py"), (CASH_CASES, "postgres_cash.py"),
                          (SALES_CASES, "postgres_sales.py"), (ACCOUNT_CASES, "postgres_accounts.py"),
                          (TRADE_DOCUMENT_CASES, "postgres_trade_documents.py"),
                          (COMMERCE_PAYMENT_CASES, "postgres_commerce_payments.py"),
                          (E_DOCUMENT_CASES, "postgres_e_documents.py"),
                          (REPORT_CASES, "postgres_reports.py"),
                          (WORKSHOP_CASES, "postgres_workshop.py"),
                          (STOCK_OPERATIONS_CASES, "postgres_stock_operations.py"),
                          (GOLD_TRADE_CASES, "postgres_gold.py"), (MARKET_CASES, "postgres_market.py"),
                          (ACCESS_CASES, "postgres_access.py")):
        for test_id in cases:
            if migration and api and test_host:
                succeeded = run.execute(test_id, PYTHON, f"tests/integration/{script}", test_id,
                                        blocked=(77,)) and succeeded
            else:
                run.skip([test_id], "Migration veya test API derlemesi gerekli.")
                succeeded = False

    # Normal koşuda kontrollü hata senaryosunu çalıştırma. Tarayıcı kurulumu yerel veya CI ortamına göre seçilir.
    cases = [test_id for test_id in BROWSER_CASES if not test_id.startswith("S-03")]
    if migration and api and web:
        install = ("npm", "--prefix", "src/web", "exec", "--", "playwright", "install")
        if browser_dependencies:
            browser_ready = run.execute("install-browser", *install, "--with-deps", "chromium")
        elif run.env.get("PLAYWRIGHT_CHANNEL") == "chrome":
            browser_ready = True
        else:
            browser_ready = run.execute("install-browser", *install, "chromium")
        if browser_ready:
            for test_id in cases:
                if test_id.startswith(("WEB-GOLD", "PANEL-", "P03-", "I04-", "C05-")) and not test_host:
                    run.skip([test_id], "Tarayıcı senaryosunun fixture'ı için test derlemesi gerekli.")
                    succeeded = False
                    continue
                succeeded = run.browser(test_id) and succeeded
            return int(not succeeded)
    run.skip(cases, "Migration, derleme veya tarayıcı kurulumu tamamlanmadı.")
    return 1


# Hazır API ve web derlemelerini geçici yerel adreslerde başlatıp Node HTTP testlerini çalıştırır.
def smoke():
    with tempfile.TemporaryDirectory(prefix="bkp-smoke-", dir="/tmp") as directory:
        with Cluster(directory).api() as (api, _), web_server(directory, api) as web:
            return subprocess.run(SMOKE, cwd=ROOT, env=os.environ | {"ASPNETCORE_URLS": api, "WEB_BASE_URL": web}).returncode


# İki kontrollü assertion, raporlar ve trace beklenir. Beklenen kanıtlar varsa CI işini hata durumuna geçirmek için 1 döner.
def failure_probe(run):
    dotnet_id = "S-03[dotnet-failure]"
    browser_id = "S-03[playwright-failure]"
    dotnet = run.dotnet(dotnet_id, dotnet_id, expected_failure=True)
    browser = run.browser(browser_id, expected_failure=True)
    trace = run.output / "browser" / browser_id / "trace-16x9.zip"
    if all((dotnet, browser, trace.is_file(),
            "Playwright CI failure probe" in (run.output / "logs" / f"{browser_id}.log").read_text(encoding="utf-8"))):
        print("S-03 | İki kontrollü test hatası, TRX, JSON ve Playwright trace doğrulandı.", flush=True)
        return 1
    print("S-03 | Beklenen kontrollü hatalar veya kanıt dosyaları eksik.", file=sys.stderr)
    return 2


# Çalışma modunu ve kanıt dizinini komut satırından alır. Duman modu iç süreç olarak da çağrılır.
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--browser-dependencies", action="store_true")
    modes.add_argument("--failure-probe", action="store_true")
    modes.add_argument("--smoke", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.smoke:
        return smoke()
    if args.output is None:
        parser.error("--output gerekli")
    if args.output.exists():
        parser.error("--output yeni bir dizin olmalı")
    run = Run(args.output.resolve())
    return failure_probe(run) if args.failure_probe else verify(run, args.browser_dependencies)


if __name__ == "__main__":
    sys.exit(main())
