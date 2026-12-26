import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { signIn } from "./panel_sign_in.mjs";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: base, WEB_EVIDENCE_DIR: evidence, PLAYWRIGHT_CHANNEL: channel } = process.env;
const [testId] = process.argv.slice(2);
const [, width, height] = /\[(\d+)x(\d+)\]$/.exec(testId);
const namespace = "/api/panel/branches/1";

await mkdir(evidence, { recursive: true });
const browser = await chromium.launch(channel ? { channel } : {});
console.log(`${testId} | Chrome ${browser.version()} | Playwright ${require("playwright/package.json").version}`);
try {
  const context = await browser.newContext({ viewport: { width: +width, height: +height }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const text = (value) => page.getByText(value, { exact: true });
  const gramBalance = page.getByTestId("fine-gold-balance");

  async function setup(path, data) {
    const response = await context.request.post(base + namespace + path, { headers: { Origin: base }, data });
    assert.equal(response.status(), 201, path);
    return response.json();
  }

  async function read(path) {
    const response = await context.request.get(base + namespace + path);
    assert.equal(response.status(), 200, path);
    return response.json();
  }

  async function clickAndCheck(path, label, status) {
    const received = page.waitForResponse((response) => response.url() === base + namespace + path && response.request().method() === "POST");
    await button(label).click();
    assert.equal((await received).status(), status, path);
  }

  async function capture(name) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: join(evidence, `${name}.png`), animations: "disabled" });
  }

  async function snapshot(customer, expected) {
    const [vault, cash, stock, account] = await Promise.all([
      read("/gold"), read("/cash"), read("/inventory"), read(`/accounts/parties/${customer.id}`),
    ]);
    const actual = [stock.pieces.filter(({ available }) => available).length, vault.balanceFineGrams,
      cash.day.expectedCash, account.balanceTry, account.balanceFineGrams, vault.movements.length];
    assert.deepEqual(actual, expected);
    console.log(`Stok / altın / TL kasa / TL cari / has gram cari / altın hareketi = ${actual.join(" / ")}`);
  }

  await signIn(page, base, "A · Şube yöneticisi", "/panel/altin");
  await gramBalance.getByText("0,000000 g", { exact: true }).waitFor();
  const customer = await setup("/accounts/parties", { requestId: randomUUID(), kind: "customer", name: "Sentetik Müşteri" });
  const product = await setup("/inventory/products", {
    sku: "DEMO-GMS-01", name: "Gümüş kolye ucu", category: "Kolye ucu", fineness: 925, salePriceTry: "1250.00",
  });
  const piece = await setup("/inventory/pieces", { requestId: randomUUID(), productId: product.id, physicalGrams: "2.500", metalGrams: "2.500" });
  await setup("/cash/open", { openingAmount: "2000.00" });
  await button("Müşterileri yenile").click();
  await field("Müşteri").selectOption(customer.id);
  const isTrade = testId.startsWith("PANEL-GOLD-TRADE");
  if (isTrade) {
    await field("İşlem türü").selectOption("trade");
    await field("Ürün barkodu").fill(piece.barcode);
  }
  await field("Fiziksel ağırlık (g)").fill("2,750");
  await field("Metal ağırlığı (g)").fill("2,500");
  await field("Milyem").fill("750");
  await field("Anlaşılan hurda bedeli (TL)").fill("800,00");
  await page.reload();
  await field("Müşteri").locator("option:checked").filter({ hasText: "Sentetik Müşteri" }).waitFor({ state: "attached" });
  assert.equal(await field("Metal ağırlığı (g)").inputValue(), "2,500");
  assert.equal(await field("İşlem türü").inputValue(), isTrade ? "trade" : "purchase");
  console.log("Müşteri, işlem türü ve tartım yenilemede geri geldi.");
  await clickAndCheck("/gold/quote", "Hesabı göster", 200);
  await text("1,875000 g").waitFor();
  await text("1.500,00 TL").waitFor();
  await snapshot(customer, [1, "0.000000", "2000.00", "0.00", "0.000000", 0]);
  console.log("Önizleme stok, altın kasası, TL kasa, cari ve hareket sayısını değiştirmedi.");

  if (isTrade) {
    await text("1.250,00 TL").waitFor();
    await text("450,00 TL müşteri öder").waitFor();
    await field("Farkın kaydı").selectOption("account");
    await capture("takas-onayi");
    await clickAndCheck("/gold/receipts", "Takası onayla", 201);
    const trade = await field("Takas referansı").inputValue();
    await snapshot(customer, [0, "1.875000", "2000.00", "450.00", "0.000000", 1]);
    await setup(`/accounts/sales/${trade}/collections`, { requestId: randomUUID(), amount: "150.00" });
    await field("Asıl takas referansı").fill(trade);
    await button("Takası bul").click();
    const reversal = page.getByRole("region", { name: "Takas iadesi" });
    await reversal.getByText("150,00 TL çıkış", { exact: true }).waitFor();
    await reversal.getByText("300,00 TL", { exact: true }).waitFor();
    assert.equal(await button("Takas iadesini onayla").isDisabled(), true);
    await field("Barkodlu ürünü müşteriden fiziksel olarak teslim aldım.").check();
    await capture("iade-onayi");
    await clickAndCheck(`/gold/trades/${trade}/reverse`, "Takas iadesini onayla", 201);
    await reversal.getByText("Takas iadesi kaydedildi.", { exact: true }).waitFor();
    await gramBalance.getByText("0,000000 g", { exact: true }).waitFor();
    await snapshot(customer, [1, "0.000000", "2000.00", "0.00", "0.000000", 2]);
    await capture("iade-sonucu");
  } else {
    await clickAndCheck("/gold/receipts", "Hurda alımını onayla", 201);
    const lot = await field("Hurda alım referansı").inputValue();
    await gramBalance.getByText("1,875000 g", { exact: true }).waitFor();
    await snapshot(customer, [1, "1.875000", "1200.00", "0.00", "0.000000", 1]);
    await page.getByRole("table", { name: "Hurda partileri" }).getByText(lot, { exact: true }).waitFor();
    await capture("hurda-alimi");
    await field("Elden çıkan hurda partisi").selectOption(lot);
    await field("Çıkış gerekçesi").fill("Sentetik rafineri teslimi");
    await clickAndCheck(`/gold/receipts/${lot}/withdraw`, "Hurda çıkışını kaydet", 201);
    await gramBalance.getByText("0,000000 g", { exact: true }).waitFor();
    await snapshot(customer, [1, "0.000000", "1200.00", "0.00", "0.000000", 2]);
    await capture("hurda-cikisi");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
