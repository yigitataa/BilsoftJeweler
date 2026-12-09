import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const env = process.env;
const evidence = env.WEB_EVIDENCE_DIR;
const base = env.WEB_BASE_URL;
const channel = env.PLAYWRIGHT_CHANNEL || undefined;
const paths = JSON.parse(env.PANEL_DOCUMENT_PATHS);
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ channel });
const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
page.setDefaultTimeout(8000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const button = (label) => page.getByRole("button", { name: label, exact: true });
const field = (label) => page.getByLabel(label, { exact: true });
const text = (label) => page.getByText(label, { exact: true });

try {
  console.log(`${channel ?? "Chromium"} ${browser.version()} | Playwright ${require("playwright/package.json").version}`);
  await page.goto(base + paths.sale);
  await page.getByRole("link", { name: "Giriş yap" }).click();
  await button("İşletme Yöneticisi").waitFor();
  assert.deepEqual(await page.locator('button[name="subject"]').allTextContents(), ["İşletme Yöneticisi"]);
  await button("İşletme Yöneticisi").click();
  await page.goto(base + paths.sale);
  await button("Satış fişi önizle").click();
  const receipt = page.getByRole("dialog", { name: "Fiş yazdırma önizlemesi" });
  await receipt.getByText("Bilgi fişi · Mali belge yerine geçmez").waitFor();
  assert.equal(await receipt.getByRole("table", { name: "Ürün satırları" }).locator("tbody tr").count(), 2);
  await receipt.getByText("25,00 USD", { exact: false }).waitFor();
  assert.equal(await receipt.getByText("1 adet", { exact: false }).count(), 2);
  await receipt.getByText("Toplam 2.500,00 TL").waitFor();
  await receipt.screenshot({ path: join(evidence, "satis-fisi.png") });
  // Chrome renders the stylesheet in print mode without opening the operator's native print dialog.
  const pdf = await page.pdf({ path: join(evidence, "satis-fisi.pdf"), preferCSSPageSize: true });
  const width = /\/MediaBox\s*\[0 0 ([\d.]+)/.exec(pdf.toString("latin1"));
  assert.ok(width && Math.abs(Number(width[1]) - 80 * 72 / 25.4) < 2, "PDF width must match the 80 mm roll");
  await page.emulateMedia({ media: "print" });
  assert.equal(await page.getByRole("navigation", { name: "Panel gezinmesi" }).isVisible(), false);
  await page.emulateMedia({ media: "screen" });
  await button("Kapat").click();
  await text("e-Fatura / e-Arşiv").click();
  await button("Taslağı oluştur ve önizle").click();
  await text("TEST BELGESİ · Sentetik sağlayıcı").waitFor();
  const original = await page.getByText(/^UUID /).textContent();
  await button("Test belgesini gönder").click();
  await text("Gönderim sonucu belirsiz").waitFor();
  await button("Durumu sorgula").click();
  await text("Test belgesi gönderildi").waitFor();
  assert.equal(await page.getByText(/^UUID /).textContent(), original);
  await button("Durumu sorgula").click();
  assert.equal(await page.getByText(/^UUID /).textContent(), original);
  await page.screenshot({ path: join(evidence, "test-belgesi.png"), fullPage: true });
  console.log("Satış fişi 2 satır, 2.500,00 TL. Sentetik zaman aşımı aynı UUID ile çözüldü.");

  await page.goto(base + paths.single);
  await text("e-Fatura / e-Arşiv").click();
  await field("Test belge türü").selectOption("invoice");
  await button("Taslağı oluştur ve önizle").click();
  await page.getByRole("heading", { name: "Test e-Fatura", exact: true }).waitFor();

  await page.goto(base + "/panel");
  const pending = page.getByRole("region", { name: "Bekleyen ve hatalı e-belgeler" });
  await pending.getByText("e-Fatura", { exact: true }).waitFor();
  assert.equal(await pending.getByRole("listitem").count(), 1);
  await pending.getByRole("link", { name: "İlgili satış" }).click();
  await page.waitForURL((url) => url.pathname + url.search === paths.single);
  await page.getByRole("heading", { name: "Satış detayı", exact: true }).waitFor();
  console.log("Özette yalnız bekleyen e-Fatura vardı ve bağlantısı doğru satışa açıldı.");

  await page.goto(base + paths.purchase);
  await button("Ödeme fişi önizle").click();
  await receipt.getByText("Toplam 300,00 TL").waitFor();
  await receipt.getByText("İşlem sonrası kaynak borcu 2.900,00 TL").waitFor();
  assert.equal(await receipt.getByRole("table", { name: "Ürün satırları" }).locator("tbody tr").count(), 4);
  await receipt.screenshot({ path: join(evidence, "tedarikci-odeme-fisi.png") });
  await button("Kapat").click();

  await text("Gelen e-belge").click();
  await field("Belge UUID").fill("10000000-0000-4000-8000-000000000011");
  await field("Belge numarası").fill("TEST-ALIS-11");
  await field("Belge tarihi").fill("2026-12-09");
  await field("Belge tutarı (TL)").fill("3200,00");
  await button("Test belgesini alışa bağla").click();
  await page.getByRole("article", { name: "Bağlı tedarikçi belgesi" }).getByText("Belge TEST-ALIS-11 · 2026-12-09").waitFor();
  await page.screenshot({ path: join(evidence, "gelen-belge.png"), fullPage: true });
  await page.goto(base + "/panel/cari");
  await field("Cari kart").selectOption({ label: "Belge Test Müşterisi · Müşteri" });
  await button("Tahsilat fişi önizle").click();
  await receipt.getByText("Toplam 250,00 TL").waitFor();
  await button("Kapat").click();
  await text("Müşteri belge bilgileri").click();
  assert.equal(await field("Taraf türü").inputValue(), "individual");

  await page.goto(base + "/panel/belgeler");
  await field("Mağaza adı").fill("Chrome test mağazası");
  await field("Kâğıt ölçüsü").selectOption("58mm");
  await button("Ayarları kaydet").click();
  await text("Şubenin belge ayarları kaydedildi.").waitFor();
  await page.goto(base + paths.sale);
  await button("Satış fişi önizle").click();
  await receipt.getByText("Chrome test mağazası").waitFor();
  assert.deepEqual(errors, []);
  console.log("İkinci satışta e-Fatura taslağı, 4 parçalı alışa bağlı 300,00 TL ödeme fişi ve gelen test belgesi doğrulandı.");
} finally {
  await browser.close();
}
