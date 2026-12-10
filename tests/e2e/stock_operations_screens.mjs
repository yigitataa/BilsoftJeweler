import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: base, WEB_EVIDENCE_DIR: evidence, PLAYWRIGHT_CHANNEL: channel } = process.env;
const mode = process.argv[2].split(",")[1].replace("]", "");
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ channel: channel || undefined });
const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const button = name => page.getByRole("button", { name, exact: true });
const field = name => page.getByLabel(name, { exact: true });
const shown = name => page.getByText(name, { exact: true }).waitFor();
const capture = name => page.screenshot({ path: join(evidence, name), fullPage: true });

async function stock(branch = 1) {
  const response = await page.request.get(`${base}/api/panel/branches/${branch}/inventory`);
  assert.equal(response.status(), 200);
  return (await response.json()).pieces.filter(part => part.available).map(part => part.barcode);
}

async function seed(amount) {
  const url = `${base}/api/panel/branches/1/inventory`;
  const headers = { Origin: base };
  const response = await page.request.post(url + "/products", { headers, data: {
    sku: "DEMO14-UI", name: "Sentetik kolye", category: "Kolye", fineness: 925, salePriceTry: "1250.00",
  } });
  assert.equal(response.status(), 201);
  const product = await response.json();
  const codes = [];
  for (let row = 0; row < amount; row++) {
    const result = await page.request.post(url + "/pieces", { headers, data: {
      requestId: crypto.randomUUID(), productId: product.id, physicalGrams: "2.500", metalGrams: "2.500",
    } });
    assert.equal(result.status(), 201);
    codes.push((await result.json()).barcode);
  }
  return codes;
}

async function count() {
  const [one, two] = await seed(3);
  await button("Sayımı başlat").click();
  await shown("Başlangıç stoku kaydedildi.");
  await field("Barkod").fill(one);
  await field("Barkod").press("Enter");
  await shown("Barkod sayıldı.");
  await field("Barkod").fill(one);
  await button("Barkodu say").click();
  await shown("Bu barkod zaten okutuldu. Sayılan adet aynı kaldı.");
  await field("Barkod").fill(two);
  await button("Barkodu say").click();
  await shown("Barkod sayıldı.");
  await button("Sayımı bitir").click();
  await shown("Sayım bitti. Stok farkı onay bekliyor.");
  assert.equal((await stock()).length, 3);
  await page.getByText(/^Eksik 1$/).waitFor();
  await capture("sayim-oncesi.png");
  await field("Stok farkı gerekçesi").fill("Sentetik raf sayımı");
  await button("Farkı stoka uygula").click();
  await shown("Sayım farkı stoka uygulandı.");
  assert.deepEqual((await stock()).sort(), [one, two]);
  await capture("sayim-onayi.png");
  console.log("Beklenen 3, sayılan 2, eksik 1. Bitirmede stok 3, ayrı onaydan sonra 2.");
}

async function transfer() {
  const [code] = await seed(1);
  await button("Şube transferi").click();
  await page.locator("select").filter({ has: page.getByRole("option", { name: "Hedef seçin" }) }).selectOption({ label: "demo-a-ek" });
  await field("Kaynak parça barkodu").fill(code);
  await button("Barkodu ekle").click();
  await button("Taslağı kaydet").click();
  await shown("Transfer taslağı kaydedildi.");
  await button("Transferi gönder").click();
  await shown("Transfer gönderildi.");
  assert.deepEqual(await stock(), []);
  assert.deepEqual(await stock(3), []);
  await page.getByRole("heading", { name: /Gönderildi · Yolda/ }).waitFor();
  await capture("transfer-yolda.png");
  await page.getByLabel("Şube", { exact: true }).selectOption({ label: "demo-a-ek" });
  await button("Şube transferi").click();
  await button("Transferi teslim al").click();
  await shown("Transfer teslim alındı.");
  assert.deepEqual(await stock(), []);
  assert.deepEqual(await stock(3), [code]);
  await capture("transfer-teslim.png");
  console.log("Gönderimde iki satılabilir stok boş. Teslimden sonra aynı barkod yalnız hedefte.");
}

async function opening() {
  await button("Açılış aktarımı").click();
  for (const [kind, file] of [["products", "urunler.csv"], ["pieces", "parcalar.csv"], ["cash", "kasa.csv"], ["accounts", "cariler.csv"]]) {
    await page.locator(`input[name="${kind}"]`).setInputFiles(join("src/web/public/ornekler/acilis", file));
  }
  await button("Aktarımı önizle").click();
  await page.getByRole("heading", { name: "Aktarım önizlemesi" }).waitFor();
  await shown("2.000,00 TL");
  await shown("4,810000 has g");
  assert.deepEqual(await stock(), []);
  await capture("acilis-onizleme.png");
  await button("Açılışı onayla ve kaydet").click();
  await shown("Açılış aktarımı kaydedildi.");
  assert.equal((await stock()).length, 2);
  await button("Aktarımı önizle").click();
  await shown("Bu paket daha önce aktarıldı. Kayıtlar aynı kaldı.");
  assert.equal((await stock()).length, 2);
  await capture("acilis-tekrar.png");
  console.log("Önizleme stok yazmadı. 2 parça ve 2.000,00 TL açılış kaydedildi. Aynı paket stok sayısını değiştirmedi.");
}

try {
  console.log(`${channel ?? "Chromium"} ${browser.version()} | Playwright ${require("playwright/package.json").version}`);
  await page.goto(base + "/panel/stok-islemleri");
  await page.getByRole("link", { name: "Giriş yap" }).click();
  await button("İşletme Yöneticisi").waitFor();
  assert.deepEqual(await page.locator('button[name="subject"]').allTextContents(), ["İşletme Yöneticisi"]);
  await button("İşletme Yöneticisi").click();
  await page.getByRole("heading", { name: "Stok işlemleri", exact: true }).waitFor();
  await { count, transfer, import: opening }[mode]();
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(await page.locator("main").innerText().catch(() => ""));
  await capture("hata.png").catch(() => {});
  throw error;
} finally {
  await browser.close();
}
