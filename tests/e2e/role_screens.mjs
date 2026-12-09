import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const [test] = process.argv.slice(2);
const [, width, height] = /^PANEL-ROLES\[(\d+)x(\d+)\]$/.exec(test);
const { WEB_BASE_URL: web, WEB_EVIDENCE_DIR: evidence, PLAYWRIGHT_CHANNEL } = process.env;
const viewport = { width: Number(width), height: Number(height) };
const branch = web + "/api/panel/branches/1";
const headers = { Origin: web };
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch(PLAYWRIGHT_CHANNEL ? { channel: PLAYWRIGHT_CHANNEL } : {});
const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
const page = await context.newPage();
await context.tracing.start({ screenshots: true, snapshots: true });

async function modulePage(name) {
  await page.getByRole("navigation", { name: "Panel gezinmesi" }).getByRole("link", { name, exact: true }).click();
  await page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
}

try {
  console.log(`${test} | Chrome ${browser.version()} | ${width}×${height} | otomatik geçici ortam`);
  await page.goto(web + "/panel/kullanicilar");
  await page.getByRole("link", { name: "Giriş yap", exact: true }).click();
  await page.getByRole("heading", { name: "Sentetik kimlik sağlayıcısı" }).waitFor();
  assert.deepEqual(await page.locator('button[name="subject"]').allTextContents(), ["İşletme Yöneticisi"]);
  assert.equal(await page.getByText(/Davet/i).count(), 0);
  await page.getByRole("button", { name: "İşletme Yöneticisi", exact: true }).click();
  await page.getByRole("heading", { name: "İşletme kullanıcıları", exact: true }).waitFor();
  const owner = page.getByRole("row", { name: /fixture-business-admin/ });
  await owner.getByText("İşletme Yöneticisi", { exact: true }).waitFor();
  assert.equal(await page.locator("tbody tr").count(), 1);
  assert.equal(await page.getByText(/Davet/i).count(), 0);
  await page.screenshot({ path: join(evidence, "tek-yonetici.png"), fullPage: true });

  for (const [name, path] of [
    ["Fiyatlar", "price-rule"], ["Stok", "inventory"], ["Hızlı Satış", "sales"],
    ["Kasa", "cash"], ["Cari Hesaplar", "accounts"], ["Hurda ve Altın Kasası", "gold"],
  ]) {
    await modulePage(name);
    assert.equal((await context.request.get(`${branch}/${path}`)).status(), 200, name);
  }
  assert.equal((await context.request.get(web + "/api/panel/branches/2/inventory")).status(), 404);
  const market = await context.request.get(branch + "/market-prices");
  assert.equal(market.status(), 200);
  const rule = await (await context.request.get(branch + "/price-rule")).json();
  const priceResponse = await context.request.put(branch + "/price-rule", {
    headers, data: { expectedVersion: rule.ruleVersion, spread: ".02" },
  });
  assert.equal(priceResponse.status(), 200);
  assert.equal((await context.request.post(branch + "/cash/open", {
    headers, data: { openingAmount: "200.00" },
  })).status(), 201);

  await modulePage("Stok");
  await page.getByRole("button", { name: "Ürün kartı aç", exact: true }).click();
  await page.getByLabel("SKU", { exact: true }).fill("DEMO-SINGLE-ADMIN");
  await page.getByLabel("Ürün adı", { exact: true }).fill("Sentetik kolye ucu");
  await page.getByLabel("Kategori", { exact: true }).fill("Kolye");
  await page.getByLabel("Milyem", { exact: true }).fill("925");
  await page.getByLabel("Sabit satış fiyatı (TL)", { exact: true }).fill("1250,00");
  const saved = page.waitForResponse((response) => response.url() === branch + "/inventory/products"
    && response.request().method() === "POST");
  await page.getByRole("button", { name: "Kartı kaydet", exact: true }).click();
  assert.equal((await saved).status(), 201);
  await page.getByRole("rowheader", { name: /DEMO-SINGLE-ADMIN/ }).waitFor();
  console.log("Tek yönetici tüm mevcut modülleri açtı. Makas 200, kasa 201, ürün kartı 201. B stok 404.");

  await modulePage("Kullanıcılar");
  await owner.getByText("Aktif", { exact: true }).waitFor();
  assert.equal(await owner.getByRole("button", { name: "Erişimi kaldır", exact: true }).count(), 0);
  const businesses = (await (await context.request.get(web + "/api/panel/session")).json()).manageableBusinesses;
  const directoryPath = web + "/api/panel/access/businesses/" + businesses[0].id;
  const directory = await (await context.request.get(directoryPath)).json();
  const manager = directory.users[0];
  const removal = await context.request.post(`${directoryPath}/users/${manager.id}/disable`, {
    headers, data: { expectedVersion: manager.version },
  });
  assert.equal(removal.status(), 409);
  assert.equal((await removal.json()).status, "last_admin");
  assert.equal((await context.request.post(web + "/api/panel/access/claim", {
    headers, data: { code: "synthetic" },
  })).status(), 404);
  assert.equal((await context.request.get(web + "/panel/davet")).status(), 404);
  await page.screenshot({ path: join(evidence, "son-yonetici-korumasi.png"), fullPage: true });
  console.log("Davet formu ve kabul ucu 404. Son yönetici koruması sonrası hesap etkin.");
  await context.tracing.stop();
} catch (error) {
  await context.tracing.stop({ path: join(evidence, "yonetici-trace.zip") });
  throw error;
} finally {
  await browser.close();
}
