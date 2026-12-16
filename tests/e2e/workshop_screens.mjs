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
  const acceptPrint = await receipt.locator("style").textContent();
  assert.match(acceptPrint, /@page/);
  await page.pdf({ path: join(evidence, "emanet-kabul-fisi.pdf"), preferCSSPageSize: true });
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
  assert.equal(await receipt.locator("style").textContent(), acceptPrint);
  await page.pdf({ path: join(evidence, "emanet-teslim-fisi.pdf"), preferCSSPageSize: true });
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
  await page.getByText(/TL kasa tahsilatı.*2.000,00 TL/).waitFor();
  await button("Siparişi teslim et").evaluate(node => node.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: join(evidence, "siparis-teslim-onayi.png") });
  await button("Siparişi teslim et").click();
  await saved();
  await page.getByRole("link", { name: "Kasa hareketi" }).last().click();
  const movements = page.getByRole("table", { name: "Kasa hareketleri" }).locator("tbody tr");
  await movements.first().waitFor();
  assert.equal(await movements.count(), 2);
  assert.deepEqual(await movements.getByRole("cell").filter({ hasText: /^(2\.000,00|500,00) TL$/ }).allTextContents(),
    ["2.000,00 TL", "500,00 TL"]);
  await page.screenshot({ path: join(evidence, "siparis-kasa.png"), fullPage: true });
  await extendedWorkshop();
  assert.deepEqual(errors, []);
  console.log("Siparişte cari detay 2.000,00 TL gösterdi. Teslim sonrası kasa iki hareketle toplam 2.500,00 TL aldı.");
} catch (error) {
  console.error(await page.locator("main").innerText().catch(() => ""));
  await page.screenshot({ path: join(evidence, "hata.png"), fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}

async function extendedWorkshop() {
  const origin = { Origin: base };
  const prefix = "/api/panel/branches/3";
  const customerName = "Sentetik Atölye Kabul Müşterisi";
  const nav = name => page.getByRole("navigation", { name: "Panel gezinmesi" }).getByRole("link", { name, exact: true }).click();
  const capture = async (name, control) => {
    if (control) await control.evaluate(node => node.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: join(evidence, name + ".png") });
  };
  async function get(path) {
    const response = await page.request.get(base + prefix + path);
    assert.equal(response.status(), 200, path);
    return response.json();
  }
  async function totals(cash, gold, stock, movements) {
    const [drawer, vault, inventory, account] = await Promise.all([
      get("/cash"), get("/gold"), get("/inventory"), get("/accounts/parties/" + customer.id),
    ]);
    assert.equal(drawer.day.expectedCash, cash);
    assert.equal(drawer.day.movements.length, movements);
    assert.equal(vault.balanceFineGrams, gold);
    assert.equal(inventory.pieces.filter(piece => piece.available).length, stock);
    assert.deepEqual([account.balanceTry, account.balanceFineGrams], ["0.00", "0.000000"]);
    return { drawer, vault, inventory };
  }

  await page.getByRole("combobox", { name: "Şube", exact: true }).selectOption("3");
  await nav("Cari Hesaplar");
  await field("Kart adı").fill(customerName);
  await button("Cari kartı kaydet").click();
  await shown("Cari kart kaydedildi.");
  const { parties } = await get("/accounts");
  const customer = parties.find(item => item.name === customerName);
  assert.ok(customer);

  await nav("Kasa");
  await field("Açılış bakiyesi (TL)").fill("2000,00");
  await button("Kasayı aç").click();
  await page.getByRole("heading", { name: "Kasa hareketleri" }).waitFor();
  await totals("2000.00", "0.000000", 0, 0);

  await nav("Emanet ve Atölye");
  await button("Tamir").click();
  await page.locator('select[name="customerId"]').selectOption(customer.id);
  await field("Ürün açıklaması").fill("Sentetik bilezik klipsi");
  await field("Teslim alan").fill("Sentetik görevli");
  await field("Tamir bedeli (TL)").fill("350,00");
  await button("Tamir kaydet").click();
  await saved();
  await totals("2000.00", "0.000000", 0, 0);
  await field("Atölyedeki sorumlu").fill("Sentetik usta");
  await field("Açıklama").fill("Klips tamiri");
  await button("Atölyeye gönder").click();
  await saved();
  await page.getByText("Sentetik usta", { exact: true }).waitFor();
  await field("Teslim için sorumlu").fill("Sentetik tezgâh");
  await field("Açıklama").fill("Klips değiştirildi");
  await button("Teslime hazır kaydet").click();
  await saved();
  await totals("2000.00", "0.000000", 0, 0);
  await field("Açıklama").fill("Tamir nakit tahsil edildi");
  await capture("tamir-detayi", button("Tamir bedelini tahsil et"));
  await button("Tamir bedelini tahsil et").click();
  await saved();
  await totals("2350.00", "0.000000", 0, 1);
  await field("Teslim alan müşteri / temsilci").fill(customerName);
  await field("Açıklama").fill("Bilezik elden verildi");
  await button("Tamiri teslim et").click();
  await saved();
  await page.locator("select").filter({ has: page.locator('option[value="closed"]') }).selectOption("closed");
  const repair = page.locator("details").filter({ has: page.locator("summary", { hasText: "Sentetik bilezik klipsi" }) });
  await repair.waitFor();
  await repair.getByRole("link", { name: "Kasa hareketi" }).click();
  const cashRow = page.getByRole("table", { name: "Kasa hareketleri" }).getByRole("row").filter({ hasText: "350,00 TL" });
  await cashRow.getByRole("link", { name: "İşlem kaydı" }).click();
  await page.locator("summary").filter({ hasText: "Sentetik bilezik klipsi" }).waitFor();
  const repairTotals = await totals("2350.00", "0.000000", 0, 1);
  assert.equal(repairTotals.drawer.day.movements[0].amount, "350.00");
  console.log("M13-02 · 350 TL tahsil edildi; teslim ek yazım yapmadı; kasa 2350 TL ve kaynak tamir bağlantısı doğrulandı.");

  const productResponse = await page.request.post(base + prefix + "/inventory/products", { headers: origin, data: {
    requestId: crypto.randomUUID(), sku: "DEMO-13-HURDA", name: "Sentetik atölye parçası",
    category: "Kolye ucu", fineness: 750, salePriceTry: "1000.00",
  }});
  assert.equal(productResponse.status(), 201);
  const product = await productResponse.json();
  await nav("Hurda ve Altın Kasası");
  await field("Müşteri").selectOption(customer.id);
  await field("Fiziksel ağırlık (g)").fill("2,750");
  await field("Metal ağırlığı (g)").fill("2,500");
  await field("Milyem").fill("750");
  await field("Anlaşılan hurda bedeli (TL)").fill("800,00");
  await button("Hesabı göster").click();
  await button("Hurda alımını onayla").waitFor();
  await totals("2350.00", "0.000000", 0, 1);
  await button("Hurda alımını onayla").click();
  const lot = await field("Hurda alım referansı").inputValue();
  assert.match(lot, /^[a-f0-9-]{36}$/i);
  await totals("1550.00", "1.875000", 0, 2);
  await nav("Emanet ve Atölye");
  await button("Hurda dönüşümü").click();
  await page.locator('select[name="lot"]').selectOption(lot);
  await field("Gönderilen metal gram").fill("2,000");
  await field("Teslim alan atölye / kişi").fill("Sentetik atölye");
  await field("Açıklama").fill("İki parça üretim");
  await button("Hurda gönderimini kaydet").click();
  await saved();
  await totals("1550.00", "0.375000", 0, 2);
  await shown("1,500000 has g");
  await button("Parça ekle").click();
  for (const section of await page.getByRole("group", { name: /^Dönen parça/ }).all()) {
    await section.locator("select").selectOption(product.id);
    await section.getByLabel("Fiziksel gram", { exact: true }).fill("0,950");
    await section.getByLabel("Metal gram", { exact: true }).fill("0,950");
  }
  await field("İşçilik (TL)").fill("120,00");
  await field("Fire (has g)").fill("0,075000");
  await field("Fire gerekçesi").fill("Sentetik tartım farkı");
  await field("Teslim açıklaması").fill("İki yeni parça teslim alındı");
  await button("Dönen parçaları stoka al").click();
  await saved();
  const conversion = await totals("1550.00", "0.375000", 2, 2);
  assert.deepEqual(conversion.inventory.pieces.map(piece => [piece.available, piece.fineGrams]), [[true, "0.7125"], [true, "0.7125"]]);
  const returned = page.getByRole("table", { name: "Dönen stok parçaları" });
  await returned.waitFor();
  assert.equal(await returned.getByText("0,712500 has g", { exact: true }).count(), 2);
  await capture("hurda-donusumu", page.getByRole("table", { name: "Dönen stok parçaları" }));
  console.log("M13-03 · önizleme yazımsız; 1,500000 has g gönderildi; 1,425000 has g iki barkodla stoka, 0,075000 has g fireye, 0,375000 has g kaynakta.");

  await button("Özel sipariş").click();
  await page.locator('select[name="customerId"]').selectOption(customer.id);
  await field("Ürün talebi").fill("Sentetik iptal yüzüğü");
  await field("Hedef teslim tarihi").fill("2026-12-20");
  await field("Anlaşılan bedel (TL)").fill("2500,00");
  await field("Kapora (TL)").fill("500,00");
  await button("Özel sipariş kaydet").click();
  await saved();
  const deposited = await totals("2050.00", "0.375000", 2, 3);
  await page.locator("select").filter({ has: page.locator('option[value="cancelled"]') }).selectOption("cancelled");
  await page.getByText(/Kapora iadesi.*500,00 TL/).waitFor();
  await field("Açıklama").fill("Müşteri talebiyle iptal");
  await capture("siparis-iptal-onayi", button("Siparişi iptal et"));
  await button("Siparişi iptal et").click();
  await saved();
  const refunded = await totals("1550.00", "0.375000", 2, 4);
  const jobs = await get("/workshop");
  const order = jobs.jobs.find(job => job.description === "Sentetik iptal yüzüğü");
  const deposit = order.payments.find(payment => payment.kind === "deposit");
  const refund = order.payments.find(payment => payment.kind === "deposit_refund");
  assert.deepEqual([order.status, order.remaining, order.collected, deposit.amount, refund.amount, refund.sourceId],
    ["cancelled", "0.00", "0.00", "500.00", "500.00", deposit.id]);
  assert.equal(deposited.drawer.day.movements[0].id, deposit.id);
  assert.equal(refunded.drawer.day.movements[0].id, refund.id);
  console.log("M13-05 · 500 TL kapora ve eş kaynaklı iade; kasa 1550 → 2050 → 1550 TL, cari/stok/altın değişmedi.");
}
