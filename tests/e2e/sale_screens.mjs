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
const viewport = { width: Number(width), height: Number(height) };
const namespace = "/api/panel/branches/1";
const endpoint = namespace + "/sales";
const headers = { Origin: base };
const path = "/panel/satis";

await mkdir(evidence, { recursive: true });
const browser = await chromium.launch(channel ? { channel } : {});
console.log(`${testId} | Chrome ${browser.version()} | Playwright ${require("playwright/package.json").version}`);
try {
  const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = [];
  page.on("pageerror", (issue) => errors.push(issue.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const barcode = page.getByRole("textbox", { name: "Ürün barkodu" });
  const receipt = page.getByLabel("Satış referansı", { exact: true });
  const notice = page.getByRole("alert");
  const cash = page.getByRole("region", { name: "Kasa mutabakatı" });
  const refund = page.getByRole("region", { name: "Tam iade" });
  const piece = page.getByRole("region", { name: "Satılacak parça" });
  const nav = (name) => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();

  async function check(response, wanted, label) {
    assert.equal(response.status(), wanted, label);
    console.log(`${label} · HTTP ${wanted}`);
    return response.json();
  }

  async function capture(name) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: join(evidence, name + ".png"), animations: "disabled" });
  }

  async function scan(value) {
    await barcode.fill(value);
    await barcode.press("Enter");
  }

  await signIn(page, base, "A · Stok görevlisi", "/panel/stok");
  await button("Ürün kartı aç").click();
  const field = (name) => page.getByLabel(name, { exact: true });
  await field("SKU").fill("DEMO-GMS-01");
  await field("Ürün adı").fill("Gümüş kolye ucu");
  await field("Kategori").fill("Kolye ucu");
  await field("Milyem").fill("925");
  await field("Sabit satış fiyatı (TL)").fill("1250,00");
  await button("Kartı kaydet").click();
  await page.getByTestId("stock-total").getByText("0 parça", { exact: true }).waitFor();
  await button("Stok girişi").click();
  await field("Fiziksel ağırlık (g)").fill("2,500");
  await field("Metal ağırlığı (g)").fill("2,500");
  await button("Parçayı stoka al").click();
  await page.getByTestId("stock-total").getByText("1 parça", { exact: true }).waitFor();
  const code = await page.getByRole("table", { name: "Tekil parçalar" }).locator("code").textContent();
  assert.equal(code, "BK-D000001");
  await button("Çıkış yap").click();

  await signIn(page, base, "A · Kasiyer", "/panel/kasa");
  await field("Açılış bakiyesi (TL)").fill("2000,00");
  await button("Kasayı aç").click();
  await cash.getByText("2.000,00 TL", { exact: true }).first().waitFor();
  await nav("Hızlı Satış");
  await barcode.waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "sale-barcode");
  assert.equal(await barcode.evaluate((input) => getComputedStyle(input).outlineWidth), "2px");
  assert.equal(await refund.count(), 0);
  await barcode.press("Enter");
  await notice.getByText("Etiketteki barkod kodunu girin.").waitFor();
  await page.getByRole("button", { name: "Barkod alanına git" }).click();
  assert.equal(await page.evaluate(() => document.activeElement.id), "sale-barcode");
  await barcode.press("Enter");
  await notice.getByText("Etiketteki barkod kodunu girin.").waitFor();
  await button("Uyarıyı kapat").click();
  assert.equal(await page.getByText("Etiketteki barkod kodunu girin.").count(), 0);
  await scan("BK-D999999");
  await notice.getByText(/barkodla eşleşen parça bulunamadı/).waitFor();
  await barcode.fill("");
  await barcode.pressSequentially(code);
  const lookup = page.waitForResponse((response) => response.url().endsWith("/inventory/pieces/" + code));
  await barcode.press("Enter");
  assert.equal((await lookup).status(), 200);
  await piece.locator("p").filter({ hasText: "Gümüş kolye ucu" }).waitFor();
  assert.equal(await piece.locator("code").innerText(), code);
  for (const value of ["925 milyem", "2,500 g", "2,3125 g", "1.250,00 TL"]) {
    await piece.getByText(value, { exact: true }).waitFor();
  }
  assert.equal(await page.getByTestId("sale-total").textContent(), "1.250,00 TL");
  await capture("barkod-ve-odeme");

  await barcode.fill("BK-D000");
  await nav("Kasa");
  await cash.waitFor();
  await nav("Hızlı Satış");
  assert.equal(await barcode.inputValue(), "BK-D000");
  await page.reload();
  assert.equal(await barcode.inputValue(), "BK-D000");
  assert.equal(await page.getByTestId("sale-total").textContent(), "1.250,00 TL");
  await barcode.fill("");
  console.log("Taslak sepet ve yarım barkod Kasa geçişinde ve yenilemede korundu.");

  let data;
  let committed;
  await page.route(base + endpoint, async (route) => {
    data = route.request().postDataJSON();
    const response = await route.fetch();
    committed = await check(response, 201, "Bağlantı kopmadan önce sunucuda ilk satış");
    await route.abort("failed");
  }, { times: 1 });
  await button("Satışı onayla").click();
  await notice.getByText(/Aynı işlemin sonucunu almak/).waitFor();
  await page.reload();
  assert.equal(await page.getByTestId("sale-total").textContent(), "1.250,00 TL");
  const retry = page.waitForResponse((response) => response.url() === base + endpoint && response.request().method() === "POST");
  await button("Satışı onayla").click();
  const resent = await retry;
  assert.equal(resent.status(), 200);
  assert.deepEqual(resent.request().postDataJSON(), data);
  await page.getByText("Satış kaydedildi · 1.250,00 TL", { exact: true }).waitFor();
  const saleId = await receipt.inputValue();
  assert.equal(saleId, committed.id);
  console.log("Kaybolan ilk yanıtın ardından panel aynı işlem anahtarıyla HTTP 200 ve aynı satış referansını aldı.");

  await page.reload();
  assert.equal(await page.getByTestId("sale-total").textContent(), "—");
  assert.equal(await barcode.inputValue(), "");
  console.log("Başarılı satış yenilemede yeniden sepete gelmedi.");
  await page.evaluate(() => {
    const basket = Object.keys(localStorage).find(k => k.endsWith("quick-sale.basket"));
    localStorage.setItem(basket, JSON.stringify([{ salePriceTry: "geçersiz" }]));
  });
  await page.reload();
  assert.equal(await page.getByTestId("sale-total").textContent(), "—");
  console.log("Bozuk sepet kaydı sayfayı engellemedi.");
  const sendSale = () => context.request.post(base + endpoint, { headers, data: { ...data, requestId: randomUUID() } });
  const another = await check(await sendSale(), 409, "Yeni anahtarla aynı barkod");
  assert.equal(another.status, "piece_unavailable");
  await scan(code);
  await notice.getByText("Bu parça satılmış.", { exact: true }).waitFor();
  await notice.getByText("Stokta bulunan başka bir parçanın barkodunu okutun.").waitFor();
  assert.equal(await button("Satışı onayla").isDisabled(), true);
  await nav("Stok");
  await page.getByTestId("stock-total").getByText("0 parça", { exact: true }).waitFor();
  await nav("Kasa");
  await cash.getByText("3.250,00 TL", { exact: true }).waitFor();
  await button("Çıkış yap").click();

  await signIn(page, base, "A · Şube yöneticisi", path);
  await field("Asıl satış referansı").fill(saleId);
  await button("Satışı bul").click();
  await refund.locator("dl > div").filter({
    has: page.getByText("Nakit iade tutarı", { exact: true }),
  }).getByText("1.250,00 TL", { exact: true }).waitFor();
  await button("Tam iadeyi onayla").click();
  await refund.getByText(/Tam iade kaydedildi/).waitFor();
  const duplicate = await check(await context.request.post(base + endpoint + `/${saleId}/refund`, { headers, data: {} }),
    409, "Çift iade");
  assert.equal(duplicate.status, "already_refunded");
  await capture("tam-iade");

  await nav("Stok");
  await page.getByTestId("stock-total").getByText("1 parça", { exact: true }).waitFor();
  await nav("Kasa");
  await cash.getByText("2.000,00 TL", { exact: true }).first().waitFor();
  await field("Sayılan nakit (TL)").fill("2000,00");
  await button("Günü kapat").click();
  await page.getByText("Kapalı", { exact: true }).waitFor();
  const state = await (await context.request.get(base + namespace + "/cash")).json();
  assert.deepEqual([state.day.expectedCash, state.day.countedCash, state.day.cardTotal, state.day.movements.length],
    ["2000.00", "2000.00", "0.00", 2]);
  assert.deepEqual(state.day.movements.map((movement) => [movement.kind, movement.reference]).sort(),
    [["refund_cash", saleId], ["sale_cash", saleId]]);
  await nav("Hızlı Satış");
  await scan(code);
  await page.getByTestId("sale-total").getByText("1.250,00 TL", { exact: true }).waitFor();
  await button("Satışı onayla").click();
  const closed = notice.filter({ hasText: "Kasa kapalı" });
  await closed.waitFor();
  await button("Uyarıyı kapat").click();
  await closed.waitFor({ state: "hidden" });
  assert.equal(await page.getByText(/Kasa kapalı/).count(), 0, "Kapatılan uyarı satır içinde kalmamalı");
  await button("Satışı onayla").click();
  await closed.waitFor();
  await closed.getByText(/Kasayı yeniden aç/).waitFor();
  const cashLink = closed.getByRole("link", { name: "Kasa ekranını aç" });
  assert.equal(await cashLink.getAttribute("href"), "/panel/kasa");
  await page.screenshot({ path: join(evidence, "kasa-kapali.png"), animations: "disabled" });
  const [cashPage] = await Promise.all([context.waitForEvent("page"), cashLink.click()]);
  await cashPage.getByText("Kapalı", { exact: true }).waitFor();
  await cashPage.close();
  await page.getByTestId("sale-total").getByText("1.250,00 TL", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await closed.waitFor({ state: "hidden" });
  assert.equal(await page.getByText(/Kasa kapalı/).count(), 0);
  console.log("Kasa kapalı uyarısı kapatıldı, tekrar açıldı, kasa bağlantısı ve Escape doğrulandı.");
  const unchanged = await (await context.request.get(base + namespace + "/cash")).json();
  assert.equal(unchanged.day.movements.length, 2);
  assert.equal((await (await context.request.get(base + namespace + "/inventory/pieces/" + code)).json()).available, true);
  assert.deepEqual(errors, []);
  console.log("Panel stoğu 1 → 0 → 1; fiziksel kasa 2000.00 → 3250.00 → 2000.00, kapanış 2000.00; kapalı kasa reddinde iki hareket korundu.");
} finally {
  await browser.close();
}
