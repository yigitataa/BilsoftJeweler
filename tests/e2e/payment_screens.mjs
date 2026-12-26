import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { signIn } from "./panel_sign_in.mjs";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: base, WEB_EVIDENCE_DIR: evidence, PLAYWRIGHT_CHANNEL: channel, PANEL_09B_HEADED: headed } = process.env;
const [test] = process.argv.slice(2);
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ channel, headless: headed !== "1" });
const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const page = await context.newPage();
page.setDefaultTimeout(8_000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
console.log(`${test} | ${channel ?? "Chromium"} ${browser.version()} | Playwright ${require("playwright/package.json").version}`);

const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
const field = (name, scope = page) => scope.getByLabel(name, { exact: true });
const text = (name, scope = page) => scope.getByText(name, { exact: true });
const screenshot = (name) => page.screenshot({ path: join(evidence, name + ".png"), animations: "disabled" });
const cashScope = page.getByRole("region", { name: "Kasa mutabakatı" });
const breakdown = page.getByRole("list", { name: "Ödeme bileşenleri" });

async function nav(name) {
  await page.getByRole("navigation", { name: "Panel gezinmesi" }).getByRole("link", { name, exact: true }).click();
  await page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
}

async function privateApi(path, data) {
  const url = base + "/api/panel/branches/1" + path;
  const response = data === undefined ? await context.request.get(url) : await context.request.post(url, {
    data, headers: { Origin: base },
  });
  assert.ok(response.ok(), `${path} ${response.status()}`);
  return response.json();
}

async function openCash(amount) {
  await nav("Kasa");
  await field("Açılış bakiyesi (TL)").fill(amount);
  await button("Kasayı aç").click();
  await cashScope.waitFor();
}

async function prepareStock(amount, count) {
  const card = await privateApi("/inventory/products", {
    sku: "SENTETIK-10", name: "Sentetik kolye", category: "Kolye", fineness: 925, salePriceTry: amount,
  });
  const stock = [];
  for (let index = 0; index < count; index += 1) {
    stock.push(await privateApi("/inventory/pieces", {
      productId: card.id, physicalGrams: "2.500", metalGrams: "2.500", requestId: randomUUID(),
    }));
  }
  return stock;
}

async function scanBasket(stock) {
  await nav("Hızlı Satış");
  for (const piece of stock) {
    const barcode = field("Ürün barkodu");
    await barcode.fill(piece.barcode);
    await barcode.press("Enter");
    await text(piece.barcode, page.getByRole("region", { name: "Satılacak parça", exact: true })).waitFor();
  }
  await button("Karma ödeme / taksit").click();
}

async function exchange(unit) {
  await openCash("5000,00");
  await nav("Döviz ve POS");
  await field("Döviz").selectOption(unit);
  await field("Döviz miktarı").fill(unit === "USD" ? "100" : "50");
  await button("Döviz işlemini kaydet").click();
  await text("Döviz işlemi kaydedildi.").waitFor();
  await field("İşlem yönü").selectOption("sell");
  await field("Döviz miktarı").fill(unit === "USD" ? "40" : "20");
  await button("Döviz işlemini kaydet").click();
  const balance = unit === "USD" ? "60,00 USD" : "30,00 EUR";
  await text(balance).waitFor();
  await screenshot("doviz-kasasi");
  await nav("Kasa");
  const expected = unit === "USD" ? "3.000,00 TL" : "3.910,00 TL";
  await text(expected, cashScope).waitFor();
  console.log(`${unit} bakiyesi ${balance}, TL kasa ${expected}, stok ve cari hareketi yok.`);
}

async function mixed() {
  await openCash("5000,00");
  const stock = await prepareStock("1250.00", 2);
  await scanBasket(stock);
  const first = page.getByRole("group", { name: "1. ödeme bileşeni" });
  await field("Ödeme yöntemi", first).selectOption("fx");
  await field("Ödeme miktarı (USD)", first).fill("25");
  await button("Ödeme bileşeni ekle").click();
  const second = page.getByRole("group", { name: "2. ödeme bileşeni" });
  await field("Ödeme miktarı (TL)", second).fill("1650");
  await page.reload();
  assert.equal(await field("Ödeme miktarı (USD)", first).inputValue(), "25");
  assert.equal(await field("Ödeme miktarı (TL)", second).inputValue(), "1650");
  console.log("İki ödeme satırı yenilemede korundu.");
  await button("Ödemeleri hesapla").click();
  await breakdown.getByText(/25,00 USD.*34,00 TL \/ USD.*850,00 TL/).waitFor();
  await button("Satışı onayla").click();
  await text("Satış kaydedildi · 2.500,00 TL").waitFor();
  const id = await field("Satış referansı").inputValue();
  const sale = (await privateApi("/sales/" + id)).sale;
  assert.deepEqual(sale.payments.map(({ amountTry }) => amountTry), ["850.00", "1650.00"]);
  assert.equal((await privateApi("/cash")).day.expectedCash, "6650.00");
  assert.equal((await privateApi("/payments/currency")).balances.USD, "25.00");
  await page.getByRole("link", { name: "Satış detayı", exact: true }).click();
  await button("Tam iadeyi onayla").waitFor();
  await screenshot("karma-satis-detayi");
  await button("Tam iadeyi onayla").click();
  await page.getByRole("status").filter({ hasText: "Tam iade kaydedildi" }).waitFor();
  assert.equal((await privateApi("/cash")).day.expectedCash, "5000.00");
  assert.equal((await privateApi("/payments/currency")).balances.USD, "0.00");
  assert.equal((await privateApi("/inventory")).pieces.filter((piece) => piece.available).length, 2);
  console.log("2500 TL satış, iki ödeme satırı, 25 USD ve 1650 TL nakit. Tam iade kasa ve iki stok parçasını geri yükledi.");
}

async function pos() {
  await openCash("2000,00");
  await nav("Döviz ve POS");
  await field("Banka/POS adı").fill("Sentetik Banka");
  await field("En az taksit").fill("2");
  await field("En çok taksit").fill("6");
  await field("Komisyon (%)").fill("2,00");
  await button("Komisyon kuralını kaydet").click();
  await text("POS komisyon kuralı kaydedildi.").waitFor();
  await scanBasket(await prepareStock("1000.00", 1));
  await field("Ödeme yöntemi").selectOption("card");
  await field("Banka/POS").selectOption("Sentetik Banka");
  await field("Kart tutarı (TL)").fill("1000");
  await field("Taksit sayısı").fill("3");
  await button("Ödemeleri hesapla").click();
  await breakdown.getByText(/3 taksit.*20,00 TL/).waitFor();
  await screenshot("pos-onizleme");
  await field("POS işlem sonucu").selectOption("declined");
  await page.getByRole("alert").filter({ hasText: "POS ödemesi reddedildi" }).waitFor();
  assert.equal(await button("Satışı onayla").isDisabled(), true);
  await field("POS işlem sonucu").selectOption("approved");
  await page.reload();
  await field("Banka/POS").locator("option:checked").filter({ hasText: "Sentetik Banka" }).waitFor({ state: "attached" });
  assert.equal(await field("Taksit sayısı").inputValue(), "3");
  assert.equal(await field("POS işlem sonucu").count(), 0);
  assert.equal(await button("Satışı onayla").isDisabled(), true);
  await button("Ödemeleri hesapla").click();
  assert.equal(await field("POS işlem sonucu").inputValue(), "");
  await field("POS işlem sonucu").selectOption("approved");
  console.log("Banka ve taksit geldi, POS onayı yenilemeden sonra yeniden istendi.");
  await button("Satışı onayla").click();
  await text("Satış kaydedildi · 1.000,00 TL").waitFor();
  const id = await field("Satış referansı").inputValue();
  const sale = (await privateApi("/sales/" + id)).sale;
  assert.equal(sale.payments[0].posResult, "approved");
  await nav("Kasa");
  await text("1.000,00 TL", cashScope).waitFor();
  await text("2.000,00 TL", cashScope).waitFor();
  console.log("3 taksit, 1000 TL satış, 20 TL komisyon ve 1000 TL POS. Fiziksel TL 2000 olarak kaldı.");
}

async function fine(useGold) {
  await openCash(useGold ? "2000,00" : "13000,00");
  const supplier = await privateApi("/accounts/parties", { kind: "supplier", name: "Sentetik Tedarikçi", requestId: randomUUID() });
  let lot;
  if (useGold) {
    const customer = await privateApi("/accounts/parties", { kind: "customer", name: "Sentetik Hurda", requestId: randomUUID() });
    lot = await privateApi("/gold/receipts", {
      weighing: { customerId: customer.id, physicalGrams: "5.000", metalGrams: "5.000", fineness: 1000, agreedAmount: "800.00" },
      expectedUnitPrice: "800.00", settlement: "cash", requestId: randomUUID(),
    });
  }
  await nav("Cari Hesaplar");
  await field("Cari kart").selectOption(supplier.id);
  const opening = page.getByRole("form", { name: "Cari açılış bakiyesi" });
  await field("Birim", opening).selectOption("FINE_GRAM");
  await field("Açılış tutarı", opening).fill("8,900000");
  await button("Açılışı kaydet", opening).click();
  await text("8,900000 g", page.getByTestId("account-grams")).waitFor();
  if (useGold) {
    await field("Kapama yöntemi").selectOption("gold");
    await field("Kaynak altın partisi").selectOption(lot.id);
  }
  await field("Kapatılacak has gram").fill("2,000000");
  await button("Has gram ödemesini kaydet").click();
  await text("6,900000 g", page.getByTestId("account-grams")).waitFor();
  const row = page.getByRole("row").filter({ hasText: "Has gram borcu ödemesi" });
  await row.getByRole("link", { name: useGold ? "Altın hareketi" : "TL kasa hareketi" }).waitFor();
  await screenshot("has-gram-ekstresi");
  const day = (await privateApi("/cash")).day;
  const gold = await privateApi("/gold");
  assert.deepEqual([day.expectedCash, gold.balanceFineGrams], useGold ? ["1200.00", "3.000000"] : ["2900.00", "0.000000"]);
  console.log(`Has gram borcu 8.900000 → 6.900000. TL kasa ${day.expectedCash}, altın kasası ${gold.balanceFineGrams} has g.`);
}

try {
  await signIn(page, base, "İşletme Yöneticisi", "/panel");
  await text("Bugün kasa açılmadı").waitFor();
  if (test.endsWith("[USD]")) await exchange("USD");
  else if (test.endsWith("[EUR]")) await exchange("EUR");
  else if (test.endsWith("[cash]")) await fine(false);
  else if (test.endsWith("[gold]")) await fine(true);
  else if (test.endsWith("[POS]")) await pos();
  else await mixed();
  assert.deepEqual(errors, []);
} catch (error) {
  await screenshot("hata").catch(() => {});
  throw error;
} finally {
  await browser.close();
}
