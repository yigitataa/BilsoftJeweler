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
const email = "personel@example.test";
const stock = web + "/api/panel/branches/1/inventory";
const nav = "Panel gezinmesi";
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch(PLAYWRIGHT_CHANNEL ? { channel: PLAYWRIGHT_CHANNEL } : {});
const manager = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
const staff = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
const adminPage = await manager.newPage();
const staffPage = await staff.newPage();
await manager.tracing.start({ screenshots: true, snapshots: true });
await staff.tracing.start({ screenshots: true, snapshots: true });

async function openLogin(page, path) {
  await page.goto(web + path);
  await page.getByRole("link", { name: "Giriş yap", exact: true }).click();
  await page.getByRole("heading", { name: "Sentetik kimlik sağlayıcısı" }).waitFor();
}

async function modulePage(page, name) {
  await page.getByRole("navigation", { name: nav }).getByRole("link", { name, exact: true }).click();
  await page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
}

function memberRow(subject) {
  return adminPage.getByRole("row").filter({ has: adminPage.getByRole("rowheader", { name: subject, exact: true }) });
}

try {
  console.log(`${test} | Chrome ${browser.version()} | ${width}×${height} | otomatik ve geçici test ortamı`);
  await openLogin(adminPage, "/panel/kullanicilar");
  assert.deepEqual(await adminPage.locator('button[name="subject"]').allTextContents(), ["İşletme Yöneticisi"]);
  await adminPage.getByRole("button", { name: "İşletme Yöneticisi", exact: true }).click();
  await adminPage.getByRole("heading", { name: "İşletme kullanıcıları", exact: true }).waitFor();
  const modulePaths = [
    ["Fiyatlar", "price-rule"], ["Stok", "inventory"], ["Hızlı Satış", "sales"], ["Kasa", "cash"],
    ["Cari Hesaplar", "accounts"], ["Hurda ve Altın Kasası", "gold"],
  ];
  for (const [name, path] of modulePaths) {
    await modulePage(adminPage, name);
    assert.equal((await manager.request.get(web + "/api/panel/branches/1/" + path)).status(), 200, name);
  }
  console.log("Tek yönetici seçeneği doğrulandı. Fiyat, stok, satış/iade, kasa, cari ve hurda/takas modülleri 200.");
  await modulePage(adminPage, "Kullanıcılar ve Roller");
  const owner = memberRow("fixture-business-admin");
  await owner.getByRole("button", { name: "Erişimi kaldır", exact: true }).click();
  await adminPage.getByRole("alert").getByText(/Son etkin İşletme Yöneticisinin/).waitFor();
  await owner.getByText("Aktif", { exact: true }).waitFor();

  await adminPage.getByRole("button", { name: "Kullanıcı davet et", exact: true }).click();
  await adminPage.getByLabel("Davet e-postası", { exact: true }).fill(email);
  await adminPage.getByRole("checkbox", { name: "demo · Stok", exact: true }).check();
  await adminPage.getByRole("checkbox", { name: "demo · Salt Okuma", exact: true }).check();
  await adminPage.getByRole("button", { name: "Daveti oluştur", exact: true }).click();
  const code = await adminPage.getByLabel("Tek kullanımlık davet kodu", { exact: true }).inputValue();
  assert.ok(/^[0-9a-f]{64}$/.test(code), "Tek kullanımlık kod oluşturulmalı.");
  await adminPage.getByRole("button", { name: "Kodu gizle", exact: true }).click();
  await memberRow(email).getByText("Davet bekliyor", { exact: true }).waitFor();
  await memberRow(email).getByText("Stok, Salt Okuma", { exact: true }).waitFor();
  assert.equal(await adminPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await adminPage.screenshot({ path: join(evidence, "bekleyen-davet.png"), fullPage: true });

  await openLogin(staffPage, "/panel/davet");
  await staffPage.getByText("Davetli personel girişi", { exact: true }).click();
  await staffPage.getByLabel("Davetli e-posta adresi", { exact: true }).fill(email);
  await staffPage.getByRole("button", { name: "Davetli olarak giriş yap", exact: true }).click();
  await staffPage.getByText("Bu hesaba bağlı şube bulunamadı.", { exact: true }).waitFor();
  await staffPage.getByLabel("Davet kodu", { exact: true }).fill(code);
  await staffPage.getByRole("button", { name: "Daveti kabul et", exact: true }).click();
  const branch = staffPage.getByRole("combobox", { name: "Şube" });
  await branch.waitFor();
  assert.deepEqual(await branch.locator("option").allTextContents(), ["demo"]);
  assert.equal(await staffPage.getByRole("navigation", { name: nav }).getByText("Kullanıcılar ve Roller").count(), 0);
  await modulePage(staffPage, "Stok");

  await staffPage.getByRole("button", { name: "Ürün kartı aç", exact: true }).click();
  await staffPage.getByLabel("SKU", { exact: true }).fill("DEMO-09A-STOK");
  await staffPage.getByLabel("Ürün adı", { exact: true }).fill("Sentetik kolye ucu");
  await staffPage.getByLabel("Kategori", { exact: true }).fill("Kolye");
  await staffPage.getByLabel("Milyem", { exact: true }).fill("925");
  await staffPage.getByLabel("Sabit satış fiyatı (TL)", { exact: true }).fill("1250,00");
  const saved = staffPage.waitForResponse((response) => response.url() === stock + "/products"
    && response.request().method() === "POST");
  await staffPage.getByRole("button", { name: "Kartı kaydet", exact: true }).click();
  assert.equal((await saved).status(), 201);
  await staffPage.getByRole("rowheader", { name: /DEMO-09A-STOK/ }).waitFor();
  await staffPage.getByRole("button", { name: "Stok girişi", exact: true }).click();
  const receipt = staffPage.getByRole("form", { name: "Tekil stok girişi" });
  await receipt.getByLabel("Fiziksel ağırlık (g)").fill("2,500");
  await receipt.getByLabel("Metal ağırlığı (g)").fill("2,500");
  const piece = staffPage.waitForResponse((response) => response.url() === stock + "/pieces"
    && response.request().method() === "POST");
  await receipt.getByRole("button", { name: "Parçayı stoka al", exact: true }).click();
  assert.equal((await piece).status(), 201);
  await staffPage.getByTestId("stock-total").getByText("1 parça", { exact: true }).waitFor();
  await staffPage.screenshot({ path: join(evidence, "personel-stok.png"), fullPage: true });

  await modulePage(staffPage, "Fiyatlar");
  await staffPage.getByText("Bu şubede makas kuralını görüntüleyebilirsiniz.").waitFor();
  assert.equal(await staffPage.getByRole("button", { name: "Makası kaydet", exact: true }).count(), 0);
  const headers = { Origin: web };
  assert.equal((await staff.request.put(web + "/api/panel/branches/1/price-rule",
    { headers, data: { expectedVersion: 1, spread: .02 } })).status(), 404);
  await modulePage(staffPage, "Kasa");
  assert.equal((await staff.request.post(web + "/api/panel/branches/1/cash/open",
    { headers, data: { openingAmount: "100.00" } })).status(), 403);
  assert.equal((await staff.request.get(web + "/api/panel/branches/2/inventory")).status(), 404);
  console.log("Personel demo’da kart ve parça kaydetti (201/201). Makas 404, kasa açma 403, demo-b stok 404.");

  await adminPage.reload();
  await memberRow(email).getByText("Aktif", { exact: true }).waitFor();
  await memberRow(email).getByRole("button", { name: "Erişimi kaldır", exact: true }).click();
  await memberRow(email).getByText("Devre dışı", { exact: true }).waitFor();
  assert.equal((await staff.request.get(stock)).status(), 404);
  await staffPage.reload();
  await staffPage.getByText("Bu hesaba bağlı şube bulunamadı.", { exact: true }).waitFor();
  await adminPage.screenshot({ path: join(evidence, "erisim-kaldirildi.png"), fullPage: true });
  await staffPage.screenshot({ path: join(evidence, "personel-erisim-yok.png") });
  console.log("Aynı personel çereziyle sonraki stok isteği 404. Yenilemede şube yok. Yönetici listesinde Devre dışı.");
  await manager.tracing.stop();
  await staff.tracing.stop();
} catch (error) {
  await manager.tracing.stop({ path: join(evidence, "yonetici-trace.zip") });
  await staff.tracing.stop({ path: join(evidence, "personel-trace.zip") });
  throw error;
} finally {
  await browser.close();
}
