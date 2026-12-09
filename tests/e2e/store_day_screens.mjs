import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { signIn } from "./panel_sign_in.mjs";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: base, WEB_EVIDENCE_DIR: evidence, PLAYWRIGHT_CHANNEL: channel, PANEL_09B_HEADED: headed } = process.env;
const [test] = process.argv.slice(2);
const viewportMatch = /\[(\d+)x(\d+)\]$/.exec(test);
const viewport = viewportMatch ? { width: +viewportMatch[1], height: +viewportMatch[2] } : { width: 1366, height: 768 };
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ channel, headless: headed !== "1" });
const context = await browser.newContext({ viewport });
const page = await context.newPage();
page.setDefaultTimeout(8_000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
console.log(`${test} | ${channel ?? "Chromium"} ${browser.version()} | Playwright ${require("playwright/package.json").version} | ${headed === "1" ? "pencereli" : "başsız"}`);

const button = (name) => page.getByRole("button", { name, exact: true });
const field = (name) => page.getByLabel(name, { exact: true });
const text = (name, scope = page) => scope.getByText(name, { exact: true });
const link = (name, scope = page) => scope.getByRole("link", { name, exact: true });
async function nav(name) {
  await link(name, page.getByRole("navigation", { name: "Panel gezinmesi" })).click();
  await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor();
}
const metrics = page.getByRole("definition");
const recent = page.getByRole("region", { name: "Son işlemler" });
const stock = page.getByRole("table", { name: "Tekil parçalar" });
const cash = page.getByRole("region", { name: "Kasa mutabakatı" });
const detail = page.getByRole("heading", { name: "Satış detayı", exact: true });
const manager = "İşletme Yöneticisi";
const cover = (name) => page.screenshot({ path: join(evidence, name + ".png"), animations: "disabled" });

async function metric(label, value) {
  const item = page.getByLabel("Mağaza göstergeleri").locator("div").filter({ has: text(label) });
  await text(value, item).waitFor();
}

async function setFields(fields) {
  for (const [name, value] of Object.entries(fields)) await field(name).fill(value);
}

async function lookup(code) {
  const entry = field("Ürün barkodu");
  await entry.fill("");
  await entry.pressSequentially(code);
  await entry.press("Enter");
  await text(code, page.getByRole("region", { name: "Satılacak parça" })).waitFor();
}

async function standardSignIn() {
  const open = await page.goto(base + "/panel");
  assert.equal(open.status(), 200);
  await link("Giriş yap").click();
  await page.getByRole("heading", { name: "Sentetik kimlik sağlayıcısı" }).waitFor();
  assert.equal(new URL(page.url()).protocol, "http:");
  assert.deepEqual(await page.locator('button[name="subject"]').allTextContents(), [manager]);
  await button(manager).click();
}

async function legacyCertificate() {
  const response = await page.goto(base + "/panel");
  assert.equal(response.status(), 200);
  const blocked = page.waitForEvent("requestfailed", {
    predicate: (request) => request.isNavigationRequest() && new URL(request.url()).pathname === "/authorize",
  });
  const clicked = link("Giriş yap").click().catch(() => {});
  const failure = (await blocked).failure()?.errorText;
  await clicked;
  assert.match(failure, /ERR_CERT_AUTHORITY_INVALID/);
  console.log(`/panel 200. Eski HTTPS /authorize: ${failure}.`);
  await cover("sertifika-engeli");
}

async function summaryStates() {
  let respond;
  const delayed = new Promise((resolve) => { respond = resolve; });
  await page.route("**/api/panel/branches/1/store-day", async (route) => {
    await delayed;
    await route.fulfill({ status: 503, json: { status: "not_ready" } });
  }, { times: 1 });
  await signIn(page, base, manager, "/panel");
  await text("Mağaza özeti yükleniyor…").waitFor();
  assert.equal(await metrics.count(), 0);
  respond();
  await page.getByRole("alert").getByText("Mağaza özeti yüklenemedi.").waitFor();
  assert.equal(await metrics.count(), 0);
  await cover("ozet-hata");
  await button("Tekrar dene").click();
  await text("Bugün tedarikçi alımı, satış veya tam iade kaydı yok.").waitFor();
  await metric("Satılabilir stok", "0 parça");
  await metric("Kasa", "Kapalı");
  console.log("Yükleniyor ve 503 durumunda tutarlar görünmedi. Tekrarla doğrulanmış sıfır stok ve boş gün geldi.");
  await cover("ozet-bos");
}

async function storeDay() {
  await standardSignIn();
  await text("Bugün tedarikçi alımı, satış veya tam iade kaydı yok.").waitFor();
  const selected = field("Şube");
  assert.equal(await selected.inputValue(), "1");
  assert.equal(await selected.locator("option").count(), 2);
  const istanbulDate = new Intl.DateTimeFormat("tr-TR", {
    timeZone: "Europe/Istanbul", day: "2-digit", month: "2-digit", year: "numeric",
  }).format(new Date());
  await text(istanbulDate).waitFor();
  await metric("Kasa", "Kapalı");
  await link("Kasayı aç").click();
  await field("Açılış bakiyesi (TL)").fill("2000,00");
  await button("Kasayı aç").click();
  await text("2.000,00 TL", cash).waitFor();

  await nav("Mağaza Özeti");
  await link("Ürün kartı oluştur").click();
  await setFields({ SKU: "DEMO-09B-01", "Ürün adı": "Sentetik kolye ucu", Kategori: "Kolye ucu",
    Milyem: "925", "Sabit satış fiyatı (TL)": "1250,00" });
  await button("Kartı kaydet").click();
  await text("DEMO-09B-01 kartı açıldı. Stok adedi 0.").waitFor();

  await nav("Mağaza Özeti");
  await link("Tedarikçi alımı kaydet").click();
  await field("Kart türü").selectOption("supplier");
  await field("Kart adı").fill("Sentetik Tedarikçi");
  await button("Cari kartı kaydet").click();
  await text("Cari kart kaydedildi.").waitFor();
  await field("Tedarikçi").selectOption({ label: "Sentetik Tedarikçi" });
  await field("Ürün kartı").selectOption({ label: "DEMO-09B-01 · Sentetik kolye ucu" });
  await setFields({ "Fiziksel gram": "2,500", "Metal gram": "2,500", "Alış maliyeti (TL)": "800,00",
    "Alımda ödenen nakit (TL)": "0" });
  await button("Alımı kaydet").click();
  await text("800,00 TL", page.getByTestId("account-try")).waitFor();
  await link("Parçayı stokta aç").click();
  const barcode = "BK-D000001";
  await text(barcode, stock).waitFor();
  await page.reload();
  await text(barcode, stock).waitFor();
  await text("1 parça", page.getByTestId("stock-total")).waitFor();
  await button(`${barcode} etiketini aç`).click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await nav("Mağaza Özeti");
  await metric("Tedarikçi alımı", "800,00 TL");
  await metric("Satılabilir stok", "1 parça");
  await text("Beklenen nakit · 2.000,00 TL").waitFor();
  await link("Alım kaydı", recent).click();
  await text("800,00 TL", page.getByTestId("account-try")).waitFor();
  await link(barcode, page.getByRole("table", { name: "Tedarikçi alımları" })).waitFor();
  console.log("Vadeli alım sonrası stok 1, nakit 2.000,00 TL, tedarikçiye borç 800,00 TL. Stok derin bağlantısı yenilemeden sonra tekrar açıldı.");

  await nav("Hızlı Satış");
  await lookup(barcode);
  await text("1.250,00 TL", page.getByTestId("sale-total")).waitFor();
  await button("Satışı onayla").click();
  await text("Satış kaydedildi · 1.250,00 TL").waitFor();
  await nav("Mağaza Özeti");
  await page.reload();
  await metric("Satış", "1.250,00 TL");
  await metric("Satılabilir stok", "0 parça");
  await text("Beklenen nakit · 3.250,00 TL").waitFor();
  await cover("satis-sonrasi-ozet");

  const saleRow = recent.getByRole("listitem").filter({ has: text("Satış") });
  await link(`Parça kaydı · ${barcode}`, saleRow).click();
  await text("Satıldı", stock).waitFor();
  await nav("Mağaza Özeti");
  await link("Kasa hareketi", saleRow).click();
  const saleMovement = page.getByRole("row", { name: /Nakit satış/ });
  await text("1.250,00 TL", saleMovement).waitFor();
  await text("3.250,00 TL", cash).waitFor();
  await page.reload();
  await text("1.250,00 TL", saleMovement).waitFor();
  await nav("Mağaza Özeti");
  await link("Alım kaydı", recent).click();
  await text("800,00 TL", page.getByTestId("account-try")).waitFor();
  await nav("Mağaza Özeti");
  await link("Satış detayı", saleRow).click();
  await detail.waitFor();
  await page.reload();
  await detail.waitFor();
  await button("Tam iadeyi onayla").click();
  await page.getByRole("status").filter({ hasText: "Tam iade kaydedildi" }).waitFor();
  console.log("Satış 1.250,00 TL: stok 0, kasa 3.250,00 TL, tedarikçi borcu 800,00 TL. Satış, kasa ve satılan parça panelden açıldı.");

  await nav("Mağaza Özeti");
  await metric("Tam iade", "1.250,00 TL");
  await metric("Satılabilir stok", "1 parça");
  await text("Beklenen nakit · 2.000,00 TL").waitFor();
  const refundRow = recent.getByRole("listitem").filter({ has: text("Tam iade") });
  await link("Kasa hareketi", refundRow).click();
  await text("1.250,00 TL", page.getByRole("row", { name: /Nakit iade/ })).waitFor();
  await field("Sayılan nakit (TL)").fill("2000,00");
  await button("Günü kapat").click();
  await text("Kasa günü kapatıldı.").waitFor();
  await text("Kapalı").waitFor();
  await text("0,00 TL", cash.locator("div").filter({ has: text("Fark") })).waitFor();

  await nav("Hızlı Satış");
  await lookup(barcode);
  await button("Satışı onayla").click();
  const alert = page.getByRole("alert").filter({ hasText: "Kasa kapalı." });
  await link("Kasa ekranını aç", alert).waitFor();
  await cover("kapali-kasa-yonlendirme");
  await link("Kasa ekranını aç", alert).click();
  await text("Kapalı").waitFor();
  await text("2.000,00 TL", cash.locator("div").filter({ has: text("Sayılan nakit") })).waitFor();
  console.log("Tam iade sonrası stok 1, nakit 2.000,00 TL. Kapanış farkı 0,00 TL. Kapalı kasa uyarısı doğru kasa ekranını açtı.");

  await nav("Mağaza Özeti");
  await text("Kapanış · 2.000,00 TL").waitFor();
  await link(`Parça kaydı · ${barcode}`, refundRow).click();
  await text(barcode, stock).waitFor();
  await selected.selectOption("3");
  assert.equal(await text(barcode, stock).count(), 0);
  await text("Henüz fiziksel parça yok.", stock).waitFor();
  await nav("Mağaza Özeti");
  await metric("Satılabilir stok", "0 parça");
  await metric("Tedarikçi alımı", "0,00 TL");
  await text("Bugün kasa açılmadı").waitFor();
  assert.equal(await recent.getByRole("listitem").count(), 0);
  await page.reload();
  await metric("Satılabilir stok", "0 parça");
  assert.equal(await selected.inputValue(), "3");
  await selected.selectOption("1");
  await metric("Satılabilir stok", "1 parça");
  await text("Kapanış · 2.000,00 TL").waitFor();
  const release = Promise.withResolvers();
  await page.route("**/api/panel/branches/3/store-day", async (route) => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await selected.selectOption("3");
  await text("Mağaza özeti yükleniyor…").waitFor();
  assert.equal(await text("Kapanış · 2.000,00 TL").count(), 0);
  release.resolve();
  await text("Bugün kasa açılmadı").waitFor();
  await selected.selectOption("1");
  await metric("Satılabilir stok", "1 parça");
  assert.equal(await context.request.get(base + "/api/panel/branches/2/store-day").then((response) => response.status()), 404);
  console.log("İkinci şubede eski parça ve işlemler temizlendi. Yenileme ikinci şubeyi korudu. İlk şubenin kapanışı korundu. Yabancı işletme özeti 404.");
  await cover("kapanis-ozeti");
}

try {
  if (test.endsWith("[legacy-certificate]")) await legacyCertificate();
  else if (test.endsWith("[production]")) {
    await standardSignIn();
    await text("Giriş doğrulanamadı. Kimlik sağlayıcısından tekrar giriş yapın.").waitFor();
    const result = await context.request.get(base + "/api/panel/branches/1/store-day");
    assert.equal(result.status(), 401);
    console.log("Üretim API'si sentetik belirteci reddetti. Panel oturumu açılmadı, özel özet 401.");
  } else if (test.endsWith("[states]")) await summaryStates();
  else await storeDay();
  assert.deepEqual(errors, []);
} catch (error) {
  await cover("hata").catch(() => {});
  throw error;
} finally {
  await browser.close();
}
