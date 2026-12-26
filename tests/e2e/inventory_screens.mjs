import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { signIn } from "./panel_sign_in.mjs";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: base, WEB_EVIDENCE_DIR: evidence, PLAYWRIGHT_CHANNEL: channel } = process.env;
const [testId] = process.argv.slice(2);
const viewport = testId.endsWith("[1920x1080]") ? { width: 1920, height: 1080 } : { width: 1366, height: 768 };
const path = "/panel/stok";
const inventory = "/api/panel/branches/1/inventory";
const productName = "Gümüş kolye ucu";
const code = "BK-D000001";

async function status(message, expected) {
  assert.equal(message.status(), expected);
  console.log(`${message.request().method()} ${new URL(message.url()).pathname} HTTP ${message.status()}`);
}

async function create(page, opened = false) {
  if (!opened) await page.getByRole("button", { name: "Ürün kartı aç" }).click();
  await page.getByLabel("SKU", { exact: true }).fill("DEMO-GMS-01");
  await page.getByLabel("Ürün adı").fill(productName);
  await page.getByLabel("Kategori").fill("Kolye ucu");
  await page.getByLabel("Milyem", { exact: true }).fill("925");
  await page.getByLabel("Sabit satış fiyatı (TL)").fill("1250,00");
  const response = page.waitForResponse((item) => item.url().endsWith(inventory + "/products") && item.request().method() === "POST");
  await page.getByRole("button", { name: "Kartı kaydet" }).click();
  await status(await response, 201);
  const card = page.getByRole("table", { name: "Ürün kartları" }).getByRole("row", { name: /DEMO-GMS-01/ });
  assert.deepEqual(await card.getByRole("cell").allTextContents(), ["Kolye ucu", "925 milyem", "1.250,00 TL", "0"]);
  assert.equal(await page.getByTestId("stock-total").innerText(), "0 parça");
  console.log("Kart açılışı 1.250,00 TL, 925 milyem ve 0 stok.");
  return card;
}

async function receive(page, card) {
  await page.getByRole("button", { name: "Stok girişi", exact: true }).click();
  const form = page.getByRole("form", { name: "Tekil stok girişi" });
  await form.getByLabel("Fiziksel ağırlık (g)").fill("2,500");
  await form.getByLabel("Metal ağırlığı (g)").fill("2,500");
  const response = page.waitForResponse((item) => item.url().endsWith(inventory + "/pieces") && item.request().method() === "POST");
  await page.getByRole("button", { name: "Parçayı stoka al" }).click();
  const saved = await response;
  await status(saved, 201);
  const { barcode, physicalGrams, metalGrams, fineGrams } = await saved.json();
  assert.deepEqual([barcode, physicalGrams, metalGrams, fineGrams], [code, "2.500", "2.500", "2.3125"]);
  await page.getByTestId("stock-total").getByText("1 parça", { exact: true }).waitFor();
  assert.equal(await card.getByRole("cell").last().innerText(), "1");
  const pieces = page.getByRole("table", { name: "Tekil parçalar" });
  assert.deepEqual(await pieces.getByRole("columnheader").allTextContents(),
    ["Ürün / Barkod", "Fiziksel gram", "Metal gram", "Has gram", "Etiket"]);
  const row = pieces.getByRole("row", { name: new RegExp(code) });
  assert.deepEqual((await row.getByRole("cell").allTextContents()).slice(0, 3), ["2,500 g", "2,500 g", "2,3125 g"]);
  console.log(`${code}: fiziksel 2,500 g, metal 2,500 g, has 2,3125 g. 1 kart, 1 parça.`);
  return row;
}

async function label(page, row) {
  await row.getByRole("button", { name: `${code} etiketini aç` }).click();
  const dialog = page.getByRole("dialog", { name: "Barkod etiketi" });
  await dialog.waitFor();
  await dialog.getByText(code, { exact: true }).waitFor();
  const bars = dialog.getByRole("img", { name: `Code 128 · ${code}` });
  const representation = await bars.evaluate((element) => {
    const width = Number(element.getAttribute("viewBox").split(" ")[2]);
    const modules = Array(width).fill("0");
    for (const rect of element.querySelectorAll("rect")) {
      const start = Number(rect.getAttribute("x"));
      modules.fill("1", start, start + Number(rect.getAttribute("width")));
    }
    return modules.join("");
  });
  const words = [
    "211214", "131123", "112331", "122132", "112313", "113141",
    "212222", "212222", "222122", "411212", "2331112",
  ];
  const expected = "0".repeat(10) + words.map((pattern) => [...pattern]
    .map((width, index) => (index % 2 ? "0" : "1").repeat(Number(width))).join("")).join("") + "0".repeat(10);
  assert.equal(representation, expected);
  return { dialog, representation };
}

async function search(page, keypress) {
  const field = page.getByRole("searchbox", { name: "Barkod" });
  if (keypress) {
    await field.fill("");
    await field.pressSequentially(code);
  } else {
    await field.fill(code.toLowerCase());
  }
  const response = page.waitForResponse((item) => item.url().endsWith(inventory + "/pieces/" + code));
  if (keypress) await field.press("Enter");
  else await page.getByRole("button", { name: "Ara", exact: true }).click();
  await status(await response, 200);
  await page.getByText("Barkodla eşleşen 1 parça bulundu.").waitFor();
  await page.getByRole("table", { name: "Tekil parçalar" }).getByRole("rowheader", { name: new RegExp(code) }).waitFor();
}

async function printPdf(page, filename) {
  await page.emulateMedia({ media: "print" });
  try {
    assert.equal(await page.getByRole("heading", { name: "Stok", exact: true }).isVisible(), false);
    assert.equal(await page.getByTestId("stock-label").isVisible(), true);
    const pdf = await page.pdf({ path: join(evidence, filename), preferCSSPageSize: true });
    const document = pdf.toString("latin1");
    const size = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(document);
    assert.ok(size, "Print PDF MediaBox");
    assert.ok(Math.abs(Number(size[1]) - 50 * 72 / 25.4) < 2 && Math.abs(Number(size[2]) - 25 * 72 / 25.4) < 2, size[0]);
    assert.equal([...document.matchAll(/\/Type \/Page\b/g)].length, 1);
    return [size[1], size[2]];
  } finally {
    await page.emulateMedia({ media: "screen" });
  }
}

await mkdir(evidence, { recursive: true });
const browser = await chromium.launch(channel ? { channel } : {});
try {
  const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  console.log(`Playwright ${require("playwright/package.json").version} · Chromium ${browser.version()} · ${viewport.width}×${viewport.height}`);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (testId.startsWith("PANEL-TV")) {
    page.setDefaultTimeout(7000);
    await signIn(page, base, "A · Stok görevlisi", path);
    const card = await create(page);
    const feed = base + "/api/v2/public/stores/demo/tv";
    const read = async () => (await context.request.get(feed)).json();
    const dialog = page.getByRole("dialog");
    const edit = () => card.getByRole("button", { name: /TV yayını/ }).click();
    await edit();
    await dialog.getByLabel("TV’de göster").check();
    assert.ok(await dialog.getByText("Yayını kaydet").isDisabled());
    await dialog.getByLabel("Fotoğraf ekle").setInputFiles({
      name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from("invalid"),
    });
    await dialog.getByText("Fotoğraf açılamadı.").waitFor();
    const pictures = await page.evaluate(() => ["#98521b", "#7a7146", "#282c36"].map(color => {
      const canvas = document.createElement("canvas");
      const c = canvas.getContext("2d");
      c.fillStyle = color;
      c.fillRect(0, 0, 300, 150);
      c.strokeStyle = "#ffe3a0";
      c.lineWidth = 6;
      c.beginPath();
      c.arc(150, 75, 48, 0, Math.PI * 2);
      c.stroke();
      return canvas.toDataURL().split(",")[1];
    }));
    await dialog.getByLabel("Fotoğraf ekle").setInputFiles(pictures.map((data, i) =>
      ({ name: i + ".png", mimeType: "image/png", buffer: Buffer.from(data, "base64") })));
    await dialog.getByRole("img").nth(2).waitFor();
    await page.screenshot({ path: join(evidence, "editor.png") });
    const save = async () => {
      const response = page.waitForResponse(r => r.url().includes("/inventory/tv/") && r.request().method() === "POST");
      await dialog.getByText("Yayını kaydet").click();
      await status(await response, 200);
      await dialog.waitFor({ state: "hidden" });
    };
    await save();
    assert.deepEqual(await read(), []);
    await receive(page, card);
    const [product] = await read();
    assert.equal(product.name, productName);
    assert.equal(product.priceTry, 1250);
    assert.equal(product.frames, 3);
    assert.deepEqual((await context.request.get(feed.replace("/demo/", "/demo-b/"))).status(), 200);
    assert.deepEqual(await (await context.request.get(feed.replace("/demo/", "/demo-b/"))).json(), []);
    const photo = feed + "/" + product.revision + "/1";
    assert.equal((await context.request.get(photo.replace("/demo/", "/demo-b/"))).status(), 404);
    console.log("Stoksuz kart gizli, stok girilince üç fotoğraf ve fiyat yayında. Diğer şube izole.");
    const tv = await browser.newPage({ viewport });
    await tv.goto(base + "/tv");
    const price = tv.getByTestId("price-amount");
    await tv.getByText("5.050,00").waitFor({ timeout: 5000 });
    const full = await price.boundingBox();
    for (const angle of [1, 2, 3]) {
      await tv.getByText("Görünüm " + angle + " / 3").waitFor({ timeout: angle === 1 ? 18000 : 4500 });
      await tv.waitForTimeout(1100);
      assert.ok(await tv.getByText("1.250,00 ₺").isVisible());
      assert.ok(await tv.getByRole("img").evaluate(img => img.naturalWidth > 0));
      const small = await price.boundingBox();
      assert.ok(small.y > viewport.height * .8 && small.y + small.height <= viewport.height && small.width < full.width);
      await tv.screenshot({ path: join(evidence, "angle-" + angle + ".png") });
      console.log("Açı", angle, "stok fiyatı ve küçük altın şeridi görünür");
    }
    await tv.getByLabel("Altın fiyatları").and(tv.locator('[data-compact="false"]')).waitFor({ timeout: 4500 });
    await tv.waitForTimeout(1100);
    assert.ok(Math.abs((await price.boundingBox()).width - full.width) < 1);
    await edit();
    await dialog.getByRole("img").nth(2).waitFor();
    await dialog.getByLabel("TV’de göster").uncheck();
    await save();
    assert.deepEqual(await read(), []);
    assert.equal((await context.request.get(photo)).status(), 404);
    console.log("Altınlar büyüdü, yayın kapatılınca fotoğraf erişimi kesildi.");
    await page.getByRole("button", { name: "Çıkış yap" }).click();
    await signIn(page, base, "A · Salt okuma", path);
    await page.getByText("Bu şubede ürün ve stok bilgilerini görüntüleyebilirsiniz.").waitFor();
    assert.equal(await card.getByRole("button", { name: /TV yayını/ }).count(), 0);
    assert.equal((await context.request.get(base + inventory + "/tv")).status(), 403);
    console.log("Salt okuma yetkisiyle TV ayarlarına erişim reddedildi.");
  } else if (testId === "I04-UI[states]") {
    await signIn(page, base, "A · Stok görevlisi", path);
    await page.getByText("Henüz ürün kartı yok.").waitFor();
    for (const [code, message] of [[503, "Stok hizmetine ulaşılamadı."], [403, "Bu şubenin stok bilgilerine erişiminiz yok."]]) {
      const received = Promise.withResolvers();
      const proceed = Promise.withResolvers();
      await page.route(base + inventory, async (route) => {
        received.resolve();
        await proceed.promise;
        await route.fulfill({ status: code });
      }, { times: 1 });
      await page.reload();
      await received.promise;
      await page.getByText("Stok yükleniyor…").waitFor();
      proceed.resolve();
      await page.getByRole("alert").getByText(message).waitFor();
      if (code === 503) {
        await page.getByRole("button", { name: "Tekrar dene" }).click();
        await page.getByText("Henüz ürün kartı yok.").waitFor();
      }
    }
    console.log("İlk yükleme, boş durum, 503 için tekrar deneme ve 403 için yetkisiz görünüm.");
  } else {
    await signIn(page, base, "A · Stok görevlisi", path);
    await page.getByText("Henüz ürün kartı yok.").waitFor();
    await page.getByText("Henüz fiziksel parça yok.").waitFor();
    assert.equal(await page.getByRole("navigation").locator('[aria-current="page"]').innerText(), "Stok");
    const openProduct = page.getByRole("button", { name: "Ürün kartı aç" });
    const sku = page.getByLabel("SKU", { exact: true });
    await openProduct.click();
    await sku.fill("TASLAK");
    await page.goto(base + "/panel/kasa");
    await page.goto(base + path);
    assert.equal(await sku.inputValue(), "TASLAK");
    await page.reload();
    assert.equal(await sku.inputValue(), "TASLAK");
    console.log("Ürün formu ve SKU sayfa değişimi ve yenilemede korundu.");
    const card = await create(page, true);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => k.endsWith("form.inventory.product"))), false);
    const row = await receive(page, card);
    const searchForm = page.getByRole("form", { name: "Barkod arama" });
    const fieldPosition = await searchForm.getByRole("searchbox").boundingBox();
    const buttonPosition = await searchForm.getByRole("button").boundingBox();
    assert.ok(fieldPosition && buttonPosition && Math.abs(fieldPosition.y - buttonPosition.y) < 2,
      "Barkod alanı ve Ara düğmesi aynı satırda");

    await page.screenshot({ path: join(evidence, "inventory.png") });
    const first = await label(page, row);
    await page.evaluate(() => {
      window.print = () => {
        document.body.dataset.printInvoked = String(Number(document.body.dataset.printInvoked ?? 0) + 1);
      };
    });
    await first.dialog.getByRole("button", { name: "Yazdır" }).click();
    assert.equal(await page.locator("body").getAttribute("data-print-invoked"), "1");

    await page.screenshot({ path: join(evidence, "label.png") });
    const size = await printPdf(page, "label.pdf");
    await first.dialog.getByRole("button", { name: "Kapat" }).press("Enter");
    await first.dialog.waitFor({state: "hidden"});
    await page.waitForFunction(label => document.activeElement?.getAttribute("aria-label") === label, `${code} etiketini aç`);
    const reprinted = await label(page, row);
    assert.equal(reprinted.representation, first.representation);
    await reprinted.dialog.getByRole("button", { name: "Yazdır" }).click();
    assert.equal(await page.locator("body").getAttribute("data-print-invoked"), "2");
    assert.deepEqual(await printPdf(page, "label-reprint.pdf"), size);
    await page.keyboard.press("Escape");
    await reprinted.dialog.waitFor({state: "hidden"});
    await page.waitForFunction(label => document.activeElement?.getAttribute("aria-label") === label, `${code} etiketini aç`);
    console.log("Etikette Kapat ve Escape odağı etiketi açan düğmeye döndürdü.");
    assert.equal(await page.getByTestId("stock-total").innerText(), "1 parça");
    console.log(`Code 128 B→C, mod-103, 10 modül boşluklar. İlk ve ikinci baskı tek sayfa ${size.join(" × ")} pt ve aynı kod.`);

    await search(page, false);
    await search(page, true);
    await page.getByRole("searchbox", { name: "Barkod" }).fill("ÖZEL");
    await page.getByRole("button", { name: "Çıkış yap" }).click();
    await signIn(page, base, "A · Salt okuma", path);
    await page.getByText("Bu şubede ürün ve stok bilgilerini görüntüleyebilirsiniz.").waitFor();
    await page.getByText(code, { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Ürün kartı aç" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Stok girişi", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: /etiketini aç/ }).count(), 0);
    console.log("Elle tıklama ve klavye okuyucusu/Enter aynı barkod yolunu kullandı. Salt okuma parça ve ürün gördü.");

    await page.getByRole("button", { name: "Çıkış yap" }).click();
    await signIn(page, base, "A · Makas yöneticisi", path);
    await page.getByText(code, { exact: true }).waitFor();
    const searchBox = page.getByRole("searchbox", { name: "Barkod" });
    assert.equal(await searchBox.inputValue(), "");
    await searchBox.fill("SUBE-1");
    await page.getByRole("combobox", { name: "Şube", exact: true }).selectOption("3");
    await page.getByText("Henüz fiziksel parça yok.").waitFor();
    const searchInput = page.getByRole("searchbox", { name: "Barkod" });
    assert.equal(await searchInput.inputValue(), "");
    await searchInput.fill(code);
    await searchInput.press("Enter");
    const missingBarcode = "Bu şubede barkodla eşleşen parça bulunamadı.";
    await page.getByRole("alert").getByText(missingBarcode).waitFor();
    await page.getByRole("button", { name: "Barkod alanına git" }).click();
    assert.equal(await page.getByText(missingBarcode).count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.id), "stock-barcode");
    assert.equal(await page.getByRole("rowheader", { name: new RegExp(code) }).count(), 0);
    await page.getByRole("combobox", { name: "Şube", exact: true }).selectOption("1");
    await page.getByTestId("stock-total").getByText("1 parça", { exact: true }).waitFor();
    assert.equal(await searchBox.inputValue(), "SUBE-1");
    console.log("Taslak kullanıcı ve şube bazında ayrıldı.");
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("bilsoft:drafts:")) throw new DOMException("full", "QuotaExceededError");
        return original.call(this, key, value);
      };
    });
    await searchBox.fill("BELLEK");
    await page.getByRole("alert").filter({ hasText: "Taslak bu sekmede tutuluyor" }).waitFor();
    const go = name => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
    await go("Kasa");
    await page.waitForURL("**/panel/kasa");
    await go("Stok");
    assert.equal(await searchBox.inputValue(), "BELLEK");
    console.log("Kota dolduğunda uyarı geldi ve taslak sekme belleğinden döndü.");
    console.log("Ek şube geçişinde eski parça silindi; aynı kod ek şubede bulunmadı.");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
