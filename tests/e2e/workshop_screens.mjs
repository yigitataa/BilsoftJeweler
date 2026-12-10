import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: base, WEB_EVIDENCE_DIR: evidence, PLAYWRIGHT_CHANNEL: channel } = process.env;
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ channel: channel || undefined });
const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
page.setDefaultTimeout(8000);
const button = name => page.getByRole("button", { name, exact: true });
const field = name => page.getByLabel(name, { exact: true });
const shown = name => page.getByText(name, { exact: true }).waitFor();
const saved = () => shown("İşlem kaydedildi.");

try {
  console.log(`${channel ?? "Chromium"} ${browser.version()} | Playwright ${require("playwright/package.json").version}`);
  await page.goto(base + "/panel/cari");
  await page.getByRole("link", { name: "Giriş yap" }).click();
  const manager = button("İşletme Yöneticisi");
  await manager.waitFor();
  assert.deepEqual(await page.locator('button[name="subject"]').allTextContents(), ["İşletme Yöneticisi"]);
  await manager.click();
  await field("Kart adı").fill("Sentetik Atölye Müşterisi");
  await button("Cari kartı kaydet").click();
  await shown("Cari kart kaydedildi.");

  await page.getByRole("link", { name: "Emanet ve Atölye" }).click();
  await page.locator('select[name="customerId"]').selectOption({ label: "Sentetik Atölye Müşterisi" });
  await field("Ürün açıklaması").fill("Sentetik kolye");
  await field("Teslim alan").fill("Sentetik görevli");
  await field("Fiziksel gram (isteğe bağlı)").fill("3,250");
  await field("Metal gram (isteğe bağlı)").fill("3,000");
  await field("Milyem (metal gram ile)").fill("585");
  await button("Emanet kaydet").click();
  await saved();
  await button("Kabul fişi").click();
  const receipt = page.getByRole("dialog", { name: "Fiş yazdırma önizlemesi" });
  await receipt.getByRole("heading", { name: "Emanet kabul fişi" }).waitFor();
  await receipt.getByText(/Metal 3,000 g.*585 milyem/).waitFor();
  await receipt.screenshot({ path: join(evidence, "emanet-kabul-fisi.png") });
  await button("Kapat").click();

  await field("Teslim alan müşteri / temsilci").fill("Sentetik müşteri");
  await field("Açıklama").fill("Kolye elden teslim edildi");
  await button("Emaneti teslim et").click();
  await saved();
  assert.equal(await button("Emaneti teslim et").count(), 0);
  await button("Teslim fişi").click();
  await receipt.getByRole("heading", { name: "Emanet teslim fişi" }).waitFor();
  await receipt.getByText(/Emanet referansı/).waitFor();
  await receipt.screenshot({ path: join(evidence, "emanet-teslim-fisi.png") });
  await button("Kapat").click();
  console.log("Emanet kabul ve teslim fişleri çalıştı. Tamamlanmış kayıtta teslim eylemi görünmüyor.");

  await page.getByRole("link", { name: "Kasa", exact: true }).click();
  await field("Açılış bakiyesi (TL)").fill("2000,00");
  await button("Kasayı aç").click();
  await page.getByRole("heading", { name: "Kasa hareketleri" }).waitFor();

  await page.getByRole("link", { name: "Emanet ve Atölye" }).click();
  await button("Özel sipariş").click();
  await page.locator('select[name="customerId"]').selectOption({ label: "Sentetik Atölye Müşterisi" });
  await field("Ürün talebi").fill("Sentetik yüzük");
  await field("Hedef teslim tarihi").fill("2026-12-20");
  await field("Anlaşılan bedel (TL)").fill("2500,00");
  await field("Kapora (TL)").fill("500,00");
  await button("Özel sipariş kaydet").click();
  await saved();

  await page.getByRole("link", { name: "Cari Hesaplar" }).click();
  await field("Cari kart").selectOption({ label: "Sentetik Atölye Müşterisi · Müşteri" });
  const orders = page.getByRole("region", { name: "Müşterinin özel siparişleri" });
  const row = orders.getByRole("row").filter({ hasText: "Sentetik yüzük" });
  await row.getByRole("cell", { name: "2.000,00 TL" }).waitFor();
  await row.getByRole("cell", { name: "Sipariş alındı" }).waitFor();
  await row.getByRole("link", { name: "Sentetik yüzük" }).click();
  await field("Açıklama").fill("Yüzük hazır");
  await button("Siparişi hazır kaydet").click();
  await saved();
  await field("Açıklama").fill("Yüzük teslim edildi");
  await button("Siparişi teslim et").click();
  await saved();
  await page.getByRole("link", { name: "Kasa hareketi" }).last().click();
  const movements = page.getByRole("table", { name: "Kasa hareketleri" }).locator("tbody tr");
  await movements.first().waitFor();
  assert.equal(await movements.count(), 2);
  assert.deepEqual(await movements.getByRole("cell").filter({ hasText: /^(2\.000,00|500,00) TL$/ }).allTextContents(),
    ["2.000,00 TL", "500,00 TL"]);
  await page.screenshot({ path: join(evidence, "siparis-kasa.png"), fullPage: true });
  assert.deepEqual(errors, []);
  console.log("Siparişte cari detay 2.000,00 TL gösterdi. Teslim sonrası kasa iki hareketle toplam 2.500,00 TL aldı.");
} catch (error) {
  console.error(await page.locator("main").innerText().catch(() => ""));
  await page.screenshot({ path: join(evidence, "hata.png"), fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
