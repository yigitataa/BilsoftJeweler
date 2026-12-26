import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { signIn } from "./panel_sign_in.mjs";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: base, WEB_EVIDENCE_DIR: evidence, PLAYWRIGHT_CHANNEL: channel } = process.env;
const [testId] = process.argv.slice(2);
const [, width, height] = /\[(\d+)x(\d+)\]$/.exec(testId);
const origin = "/api/panel/branches/1";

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
  const nav = (name) => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();

  async function post(path, action) {
    const result = page.waitForResponse((response) => response.url() === base + origin + path &&
      response.request().method() === "POST");
    await action();
    const response = await result;
    assert.equal(response.status(), 201, path);
    console.log(`POST ${path} HTTP 201`);
  }

  async function read(path) {
    const response = await context.request.get(base + origin + path);
    assert.equal(response.status(), 200);
    return response.json();
  }

  async function balances(label, supplier, customer, expected) {
    const [inventory, cash, supplierStatement, customerStatement] = await Promise.all([
      read("/inventory"), read("/cash"), read(`/accounts/parties/${supplier.id}`), read(`/accounts/parties/${customer.id}`),
    ]);
    const actual = [inventory.pieces.filter(({ available }) => available).length, cash.day.expectedCash,
      supplierStatement.balanceTry, customerStatement.balanceTry];
    assert.deepEqual(actual, expected, label);
    console.log(`${label} | stok / kasa / tedarikçi / müşteri = ${actual.join(" / ")}`);
  }

  async function party(kind, name) {
    await field("Kart türü").selectOption(kind);
    await field("Kart adı").fill(name);
    await post("/accounts/parties", () => button("Cari kartı kaydet").click());
    await text("Cari kart kaydedildi.").waitFor();
    const { parties } = await read("/accounts");
    const card = parties.find((item) => item.name === name && item.kind === kind);
    assert.ok(card);
    await page.waitForFunction((id) => [...document.querySelectorAll("select")].some((select) => select.value === id), card.id);
    await page.getByTestId("account-try").waitFor();
    return card;
  }

  async function capture(name) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: join(evidence, `${name}.png`), animations: "disabled" });
  }

  await signIn(page, base, "A · Şube yöneticisi", "/panel/stok");
  await button("Ürün kartı aç").click();
  for (const [label, value] of [["SKU", "DEMO-GMS-01"], ["Ürün adı", "Gümüş kolye ucu"],
    ["Kategori", "Kolye ucu"], ["Milyem", "925"], ["Sabit satış fiyatı (TL)", "1250,00"]]) {
    await field(label).fill(value);
  }
  await post("/inventory/products", () => button("Kartı kaydet").click());
  const { products: [product] } = await read("/inventory");
  await nav("Kasa");
  await field("Açılış bakiyesi (TL)").fill("2000,00");
  await post("/cash/open", () => button("Kasayı aç").click());
  await nav("Cari Hesaplar");
  const supplier = await party("supplier", "Sentetik Tedarikçi");
  const customer = await party("customer", "Sentetik Müşteri");
  await balances("Açılış", supplier, customer, [0, "2000.00", "0.00", "0.00"]);

  await field("Birim").selectOption("FINE_GRAM");
  await field("Açılış tutarı").fill("2,312500");
  await post(`/accounts/parties/${customer.id}/opening`, () => button("Açılışı kaydet").click());
  await page.getByTestId("account-grams").getByText("2,312500 g", { exact: true }).waitFor();

  await field("Tedarikçi").selectOption(supplier.id);
  await field("Ürün kartı").selectOption(product.id);
  await field("Fiziksel gram").fill("2,500");
  await field("Metal gram").fill("2,500");
  await field("Alış maliyeti (TL)").fill("800,00");
  await post("/accounts/purchases", () => button("Alımı kaydet").click());
  const { purchases: [purchase] } = await read(`/accounts/parties/${supplier.id}`);
  const notice = page.getByRole("status").filter({ hasText: `Alım kaydedildi · ${purchase.barcode}` });
  await notice.getByRole("link", { name: "Parçayı stokta aç" }).waitFor();
  await balances("Vadeli alım", supplier, customer, [1, "2000.00", "800.00", "0.00"]);
  await field("Cari kart").selectOption(supplier.id);
  await field("Açık alım").selectOption(purchase.id);
  await field("Ödeme tutarı (TL)").fill("300,00");
  await post(`/accounts/purchases/${purchase.id}/payments`, () => button("Ödemeyi kaydet").click());
  await page.getByTestId("account-try").getByText("500,00 TL", { exact: true }).waitFor();
  await balances("Tedarikçi ödemesi", supplier, customer, [1, "1700.00", "500.00", "0.00"]);
  const sourceLinksSupplier = await page.getByRole("table", { name: "Cari hareketler" }).getByRole("link", { name: "Kaynak kaydı aç" }).evaluateAll(links => links.map(link => link.getAttribute("href")));
  assert.ok(sourceLinksSupplier.includes(`/panel/cari?sube=1&tedarikci=${supplier.id}&alim=${purchase.id}`));
  await capture("tedarikci-ekstresi");

  await button("Çıkış yap").click();
  await signIn(page, base, "A · Kasiyer", "/panel/satis");
  await field("Ürün barkodu").fill(purchase.barcode);
  await field("Ürün barkodu").press("Enter");
  await field("Müşteri").selectOption(customer.id);
  await field("Alınan nakit (TL)").fill("500,00");
  await text("750,00 TL").waitFor();
  await page.reload();
  await field("Müşteri").locator("option:checked").filter({ hasText: "Sentetik Müşteri" }).waitFor({ state: "attached" });
  assert.equal(await field("Alınan nakit (TL)").inputValue(), "500,00");
  console.log("Seçili müşteri ve kısmi ödeme yenilemede geri geldi.");
  await capture("kismi-nakit");
  await post("/sales", () => button("Satışı onayla").click());
  const sale = { id: await field("Satış referansı").inputValue() };
  await balances("Kısmi nakit satış", supplier, customer, [0, "2200.00", "500.00", "750.00"]);
  await nav("Cari Hesaplar");
  await field("Cari kart").selectOption(customer.id);
  assert.equal(await button("Cari kartı kaydet").count(), 0);
  await field("Açık satış").selectOption(sale.id);
  await field("Tahsilat tutarı (TL)").fill("250,00");
  await post(`/accounts/sales/${sale.id}/collections`, () => button("Tahsilatı kaydet").click());
  await page.getByTestId("account-try").getByText("500,00 TL", { exact: true }).waitFor();
  await balances("Tahsilat", supplier, customer, [0, "2450.00", "500.00", "500.00"]);
  await page.getByTestId("account-grams").getByText("2,312500 g", { exact: true }).waitFor();
  const sourceLinksCustomer = await page.getByRole("table", { name: "Cari hareketler" }).getByRole("link", { name: "Kaynak kaydı aç" }).evaluateAll(links => links.map(link => link.getAttribute("href")));
  assert.ok(sourceLinksCustomer.includes(`/panel/satis?sube=1&satis=${sale.id}`));
  await capture("musteri-ekstresi");

  await button("Çıkış yap").click();
  await signIn(page, base, "A · Şube yöneticisi", "/panel/satis");
  await field("Asıl satış referansı").fill(sale.id);
  await button("Satışı bul").click();
  const refundDetails = page.getByRole("region", { name: "Tam iade" });
  async function refundAmount(label, value) {
    await refundDetails.locator("dl > div").filter({ has: text(label) }).getByText(value, { exact: true }).waitFor();
  }
  await refundAmount("Nakit iade tutarı", "750,00 TL");
  await refundAmount("Kapanacak cari borç", "500,00 TL");
  await capture("iade-onayi");
  await post(`/sales/${sale.id}/refund`, () => button("Tam iadeyi onayla").click());
  await page.getByText(/Tam iade kaydedildi/).waitFor();
  assert.equal((await read(`/sales/${sale.id}`)).refund.amount, "750.00");
  await balances("Tam iade", supplier, customer, [1, "1700.00", "500.00", "0.00"]);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
