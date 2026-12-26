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
  await text("Bugün işlem kaydı yok.").waitFor();
  await metric("Satılabilir stok", "0 parça");
  await metric("Kasa", "Kapalı");
  console.log("Yükleniyor ve 503 durumunda tutarlar görünmedi. Tekrarla doğrulanmış sıfır stok ve boş gün geldi.");
  await cover("ozet-bos");
}

async function storeDay() {
  await standardSignIn();
  await text("Bugün işlem kaydı yok.").waitFor();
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
  await metric("Brüt satış", "1.250,00 TL");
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
  await text("Kapanış sayımı · 2.000,00 TL").waitFor();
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
  await text("Kapanış sayımı · 2.000,00 TL").waitFor();
  const release = Promise.withResolvers();
  await page.route("**/api/panel/branches/3/store-day", async (route) => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await selected.selectOption("3");
  await text("Mağaza özeti yükleniyor…").waitFor();
  assert.equal(await text("Kapanış sayımı · 2.000,00 TL").count(), 0);
  release.resolve();
  await text("Bugün kasa açılmadı").waitFor();
  await selected.selectOption("1");
  await metric("Satılabilir stok", "1 parça");
  assert.equal(await context.request.get(base + "/api/panel/branches/2/store-day").then((response) => response.status()), 404);
  console.log("İkinci şubede eski parça ve işlemler temizlendi. Yenileme ikinci şubeyi korudu. İlk şubenin kapanışı korundu. Yabancı işletme özeti 404.");
  await cover("kapanis-ozeti");
}

async function reopenCash() {
  await standardSignIn();
  await text("Bugün kasa açılmadı").waitFor();
  await nav("Kasa");
  await field("Açılış bakiyesi (TL)").fill("2000,00");
  await button("Kasayı aç").click();
  await text("2.000,00 TL", cash).waitFor();
  await page.getByRole("form", { name: "Kasa hareketi" }).getByLabel("Hareket türü").selectOption("card_in");
  await setFields({ "Tutar (TL)": "300,00", Gerekçe: "Sentetik POS" });
  await button("Hareketi kaydet").click();
  await text("300,00 TL", cash).waitFor();
  await field("Sayılan nakit (TL)").fill("2000,00");
  await button("Günü kapat").click();
  await button("Kasayı yeniden aç").click();
  await text("Kasa yeniden açıldı.").waitFor();
  const archive = page.getByRole("table", { name: "Önceki kapanışlar", exact: true });
  await text("2.000,00 TL", archive.locator("tbody td").nth(0)).waitFor();
  await text("2.000,00 TL", archive.locator("tbody td").nth(1)).waitFor();
  await text("300,00 TL", archive).waitFor();
  await page.reload();
  await text("2.000,00 TL", archive.locator("tbody td").nth(0)).waitFor();
  await text("2.000,00 TL", archive.locator("tbody td").nth(1)).waitFor();
  await nav("Mağaza Özeti");
  await metric("Kasa", "Açık");
  await nav("Stok");
  await button("Ürün kartı aç").click();
  await setFields({ SKU: "DEMO-C11-01", "Ürün adı": "Sentetik kolye", Kategori: "Kolye",
    Milyem: "925", "Sabit satış fiyatı (TL)": "1250,00" });
  await button("Kartı kaydet").click();
  await text("DEMO-C11-01 kartı açıldı. Stok adedi 0.").waitFor();
  await button("Stok girişi").click();
  await setFields({ "Fiziksel ağırlık (g)": "2,500", "Metal ağırlığı (g)": "2,500" });
  await button("Parçayı stoka al").click();
  const barcode = await stock.getByRole("rowheader").locator("code").innerText();
  await nav("Hızlı Satış");
  await lookup(barcode);
  await button("Satışı onayla").click();
  await text("Satış kaydedildi · 1.250,00 TL").waitFor();
  await nav("Kasa");
  await text("3.250,00 TL", cash).waitFor();
  await field("Sayılan nakit (TL)").fill("3250,00");
  await button("Günü kapat").click();
  await text("Kapalı").waitFor();
  await text("2.000,00 TL", archive.locator("tbody td").nth(0)).waitFor();
  await text("2.000,00 TL", archive.locator("tbody td").nth(1)).waitFor();
  await text("300,00 TL", archive).waitFor();
  await cover("yeniden-kapanis");
  console.log("İlk kapanış 2.000,00 TL ve POS 300,00 TL arşivde. Yeniden açılış ve 1.250,00 TL satış sonrası kapanış 3.250,00 TL.");
}

async function purchaseFour() {
  await standardSignIn();
  await text("Bugün kasa açılmadı").waitFor();
  await nav("Kasa");
  await field("Açılış bakiyesi (TL)").fill("2000,00");
  await button("Kasayı aç").click();
  await text("2.000,00 TL", cash).waitFor();
  await nav("Stok");
  await button("Ürün kartı aç").click();
  await setFields({ SKU: "DEMO-09C-01", "Ürün adı": "Sentetik kolye ucu", Kategori: "Kolye ucu",
    Milyem: "925", "Sabit satış fiyatı (TL)": "1250,00" });
  await button("Kartı kaydet").click();
  await text("DEMO-09C-01 kartı açıldı. Stok adedi 0.").waitFor();
  await nav("Cari Hesaplar");
  await field("Kart türü").selectOption("supplier");
  await field("Kart adı").fill("Sentetik Tedarikçi 09C");
  await button("Cari kartı kaydet").click();
  await text("Cari kart kaydedildi.").waitFor();
  await button("Alış belgelerini aç").click();
  await button("Yeni alış belgesi").click();
  await page.getByLabel("Belge tedarikçisi").selectOption({ label: "Sentetik Tedarikçi 09C" });
  await field("Belgede ödenen nakit (TL)").fill("0");
  for (let index = 1; index <= 4; index += 1) {
    await button("Satır ekle").click();
    const row = page.getByRole("group", { name: `Alış satırı ${index}`, exact: true });
    await row.getByLabel("Satır ürün kartı").selectOption({ label: "DEMO-09C-01 · Sentetik kolye ucu" });
    const grams = ["2,000", "2,300", "2,500", "2,700"][index - 1];
    await row.getByLabel("Satır fiziksel gram", { exact: true }).fill(grams);
    await row.getByLabel("Satır metal gram", { exact: true }).fill(grams);
    await row.getByLabel("Satır alış maliyeti (TL)", { exact: true }).fill("800,00");
    await text("925 milyem", row).waitFor();
  }
  const first = page.getByRole("group", { name: "Alış satırı 1", exact: true });
  await first.getByLabel("Satır fiziksel gram", { exact: true }).fill("2,100");
  await first.getByLabel("Satır metal gram", { exact: true }).fill("2,100");
  await button("Satır ekle").click();
  await page.getByRole("group", { name: "Alış satırı 5", exact: true }).getByRole("button", { name: "Satırı çıkar" }).click();
  await page.reload();
  assert.equal(await first.getByLabel("Satır fiziksel gram", { exact: true }).inputValue(), "2,100");
  assert.equal(await page.getByRole("group", { name: /^Alış satırı / }).count(), 4);
  console.log("Dört satırlı yerel alış taslağı kaydetmeden yenilendi.");
  await button("Taslağı kaydet").click();
  await text("Taslak kaydedildi.").waitFor();
  const list = page.getByLabel("Alış belgesi", { exact: false }).and(page.getByRole("combobox"));
  await list.locator("option:checked").filter({ hasText: "Sentetik Tedarikçi 09C" }).waitFor({ state: "attached" });
  const documentId = await list.inputValue();
  assert.ok(documentId);
  await page.reload();
  await button("Belgeyi onayla").waitFor();
  assert.equal(await list.inputValue(), documentId);
  console.log("Kaydedilen alış belgesi sunucudan yeniden seçildi.");
  assert.equal(await first.getByLabel("Satır fiziksel gram", { exact: true }).inputValue(), "2.100");
  await button("Belgeyi onayla").click();
  await text("Belge onaylandı. Teslim alınabilir.").waitFor();
  await button("Teslim al").click();
  await text("Teslim alındı. Parçalar stoka işlendi.").waitFor();
  const table = page.getByRole("table", { name: "Alış belgesi satırları", exact: true });
  const codes = await table.getByRole("link").allTextContents();
  assert.deepEqual(codes, ["BK-D000001", "BK-D000002", "BK-D000003", "BK-D000004"]);
  await text("3.200,00 TL", page.getByTestId("account-try")).waitFor();
  await cover("dort-parca-teslim");
  return { codes, table };
}

async function tradeDay(checkReports = false) {
  const { codes } = await purchaseFour();
  await nav("Mağaza Özeti");
  await metric("Satılabilir stok", "4 parça");
  await metric("Tedarikçi alımı", "3.200,00 TL");
  await text("Beklenen nakit · 2.000,00 TL").waitFor();
  await nav("Hızlı Satış");
  await lookup(codes[0]);
  await lookup(codes[1]);
  const scan = field("Ürün barkodu");
  await scan.fill(codes[0]);
  await scan.press("Enter");
  await text("Bu barkod sepette zaten var.").waitFor();
  const cart = page.getByRole("region", { name: "Satış sepeti", exact: true });
  await text("2 satır", cart).waitFor();
  await text("2.500,00 TL", page.getByTestId("sale-total")).waitFor();
  await cart.getByRole("button", { name: `${codes[1]} satırını çıkar` }).click();
  await text("1 satır", cart).waitFor();
  await text("1.250,00 TL", page.getByTestId("sale-total")).waitFor();
  await lookup(codes[1]);
  await button("Satışı onayla").click();
  await text("Satış kaydedildi · 2.500,00 TL").waitFor();
  await nav("Mağaza Özeti");
  await metric("Brüt satış", "2.500,00 TL");
  await text("1 işlem", page.getByLabel("Mağaza göstergeleri").locator("div").filter({
    has: text("Brüt satış"),
  })).waitFor();
  await metric("Satılabilir stok", "2 parça");
  await text("Beklenen nakit · 4.500,00 TL").waitFor();
  if (checkReports) {
    await openReport("Brüt satış", "2.500,00 TL", "satis");
    const report = page.getByRole("table", { name: "Satış ve iade işlemleri", exact: true });
    await report.waitFor();
    assert.equal(await report.getByRole("row").count(), 2);
    await text("1 işlem · 2 satır").waitFor();
    await link("Satış detayı", report).click();
  } else await link("Satış detayı", recent).click();
  const rows = page.getByRole("table", { name: "Satış satırları" });
  await rows.waitFor();
  assert.deepEqual(await rows.getByRole("link").allTextContents(), codes.slice(0, 2));
  await cover("iki-satir-satis");
  await button("Tam iadeyi onayla").click();
  await page.getByRole("status").filter({ hasText: "Tam iade kaydedildi" }).waitFor();
  await nav("Mağaza Özeti");
  await metric("Tam iade", "2.500,00 TL");
  await metric("Satılabilir stok", "4 parça");
  await text("Beklenen nakit · 2.000,00 TL").waitFor();
  if (checkReports) await verifyReportLinks(codes);
  await link("Alım kaydı", recent).click();
  await text("3.200,00 TL", page.getByTestId("account-try")).waitFor();
  console.log("4 barkod ve 3.200,00 TL tedarikçi borcu. Çift barkodda 2 satır ve 2.500,00 TL. Bir satış, iki satır, 4.500,00 TL kasa. Tam iadede stok 4, kasa 2.000,00 TL.");
}

async function openReport(label, value, kind) {
  const card = page.locator("dl > div").filter({ has: text(label) });
  await link(value, card).click();
  await page.waitForURL((url) => url.pathname === "/panel/raporlar" && url.searchParams.get("rapor") === kind);
  const query = new URL(page.url()).searchParams;
  assert.equal(query.get("sube"), "1");
  assert.equal(query.get("donem"), "daily");
  assert.match(query.get("baslangic"), /^\d{4}-\d{2}-\d{2}$/);
  return query.get("baslangic");
}

async function verifyReportLinks(codes) {
  const day = await openReport("Net satış", "0,00 TL", "satis");
  const returns = page.getByRole("table", { name: "Satış ve iade işlemleri", exact: true });
  await text("2.500,00 TL", returns.getByRole("row").filter({ has: text("Tam iade") })).waitFor();
  await cover("satis-ve-iade");
  await link("Asıl satış", returns).click();
  await detail.waitFor();
  await cover("rapordan-acilan-satis");

  await nav("Mağaza Özeti");
  assert.equal(await openReport("Tedarikçi alımı", "3.200,00 TL", "alim"), day);
  const purchases = page.getByRole("table", { name: "Tedarikçi alım işlemleri", exact: true });
  await link("Alım kaydı", purchases).click();
  await page.getByRole("table", { name: "Alış belgesi satırları", exact: true }).waitFor();

  await nav("Mağaza Özeti");
  assert.equal(await openReport("Satılabilir stok", "4 parça", "stok"), day);
  const current = page.getByRole("table", { name: "Bugün satılabilir parçalar", exact: true });
  await current.waitFor();
  assert.deepEqual(await current.getByRole("link").allTextContents(), codes);
  await page.getByRole("table", { name: "Seçilen dönemin stok hareketleri", exact: true }).waitFor();
  await cover("stok-ve-hareket");
  await link(codes[0], current).click();
  await page.waitForURL((url) => url.searchParams.get("barkod") === codes[0]);
  await stock.waitFor();

  await nav("Mağaza Özeti");
  assert.equal(await openReport("Kasa", "Beklenen nakit · 2.000,00 TL", "kasa"), day);
  const register = page.getByRole("table", { name: "Kasa günleri", exact: true });
  await link("Kasa kaydı", register).click();
  await text("2.000,00 TL", cash.locator("div").filter({ has: text("Beklenen nakit (TL)") })).waitFor();

  await nav("Mağaza Özeti");
  assert.equal(await openReport("Ödenmemiş tedarikçi bakiyesi", "3.200,00 TL", "cari"), day);
  assert.equal(new URL(page.url()).searchParams.get("cari"), "supplier");
  const balances = page.getByRole("table", { name: "Cari bakiyeler", exact: true });
  await text("3.200,00 TL", balances.getByRole("row").locator("td").last()).waitFor();
  const movements = page.getByRole("table", { name: "Cari hareketler", exact: true });
  await link("Ekstre kaydı", movements).click();
  const accountEntry = page.getByRole("table", { name: "Cari hareketler", exact: true }).locator("tr[tabindex='-1']");
  await accountEntry.waitFor();
  await text("3.200,00 TL", page.getByTestId("account-try")).waitFor();
  await nav("Mağaza Özeti");
  console.log("Beş özet bağlantısı aynı şube/günle rapora açıldı. Satış ve iade, alış belgesi, barkod, kasa günü ve cari satıra ulaşıldı.");
}

async function reportStates() {
  await standardSignIn();
  await page.route("**/api/panel/branches/1/reports/sales?*", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await nav("Raporlar");
  await page.getByRole("alert").filter({ hasText: "Rapor yüklenemedi." }).waitFor();
  assert.equal(await page.getByLabel("Satış ve iade toplamları").count(), 0);
  await button("Tekrar dene").click();
  await text("Seçilen dönemde kayıt bulunamadı.").waitFor();
  await field("Dönem").selectOption("custom");
  await field("Başlangıç").fill("2026-11-01");
  await field("Bitiş").fill("2026-11-07");
  await button("Raporu getir").click();
  await page.waitForURL((url) => url.searchParams.get("bitis") === "2026-11-07");
  await text("Seçilen dönemde kayıt bulunamadı.").waitFor();
  await cover("bos-ozel-donem");
  await nav("Kasa");
  await nav("Raporlar");
  assert.equal(await field("Dönem").inputValue(), "custom");
  assert.equal(await field("Başlangıç").inputValue(), "2026-11-01");
  assert.equal(await field("Bitiş").inputValue(), "2026-11-07");
  console.log("Özel rapor tarihleri sayfa geçişinde geri geldi.");
  await field("Başlangıç").fill("2026-11-08");
  await button("Raporu getir").click();
  await page.getByRole("alert").getByText("Rapor filtreleri geçersiz. Dönemi ve tarihleri kontrol edin.").waitFor();
  await cover("gecersiz-tarih-araligi");
  for (const period of ["monthly", "yearly"]) {
    await field("Dönem").selectOption(period);
    await button("Raporu getir").click();
    await page.waitForURL((url) => url.searchParams.get("donem") === period);
    await text("Seçilen dönemde kayıt bulunamadı.").waitFor();
  }
  await page.goto(base + "/panel/raporlar?sube=3&rapor=stok&donem=daily");
  await field("Şube").locator("option:checked").filter({ hasText: "demo-a-ek" }).waitFor({ state: "attached" });
  await text("Satılabilir parça bulunamadı.").waitFor();
  await page.goto(base + "/panel/raporlar?sube=2&rapor=satis&donem=daily");
  await page.getByRole("alert").filter({ hasText: "Bu şubenin raporuna erişiminiz yok." }).waitFor();
  const forbidden = await context.request.get(base + "/api/panel/branches/2/reports/sales?period=daily");
  assert.equal(forbidden.status(), 404);
  await cover("sube-reddi");
  console.log("503 ve doğrulanmış boş dönem ayrı. Yetkili URL şube seçimini değiştirir. Yabancı şube ekranda reddedildi ve API 404 döndü.");
}

async function returnPurchasePiece() {
  const { codes, table } = await purchaseFour();
  const row = table.getByRole("row").filter({ has: link(codes[1]) });
  await row.getByRole("button", { name: "Tedarikçiye iade et", exact: true }).click();
  await text("Parça tedarikçiye iade edildi.").waitFor();
  await text("2.400,00 TL", page.getByTestId("account-try")).waitFor();
  await text("Tedarikçiye iade edildi", row).waitFor();
  await nav("Mağaza Özeti");
  await metric("Satılabilir stok", "3 parça");
  await text("Beklenen nakit · 2.000,00 TL").waitFor();
  console.log("Kaynak alış satırı iade edildi. Stok 3, borç 2.400,00 TL ve kasa 2.000,00 TL.");
}

try {
  if (test.endsWith("[legacy-certificate]")) await legacyCertificate();
  else if (test.endsWith("[production]")) {
    await standardSignIn();
    await text("Giriş doğrulanamadı. Kimlik sağlayıcısından tekrar giriş yapın.").waitFor();
    const result = await context.request.get(base + "/api/panel/branches/1/store-day");
    assert.equal(result.status(), 401);
    console.log("Üretim API'si sentetik belirteci reddetti. Panel oturumu açılmadı, özel özet 401.");
  } else if (test === "PANEL-12[states,branch-2]") await reportStates();
  else if (test.startsWith("PANEL-12-RECONCILE")) await tradeDay(true);
  else if (test.endsWith("[states]")) await summaryStates();
  else if (test.endsWith("[reopen]")) await reopenCash();
  else if (test.endsWith("[return]")) await returnPurchasePiece();
  else if (test.startsWith("PANEL-09C-DAY")) await tradeDay();
  else await storeDay();
  assert.deepEqual(errors, []);
} catch (error) {
  await cover("hata").catch(() => {});
  throw error;
} finally {
  await browser.close();
}
