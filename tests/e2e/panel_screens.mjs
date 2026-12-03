import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import { signIn } from "./panel_sign_in.mjs";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const [testId] = process.argv.slice(2);
const [, scenario, width, height] = /^(PANEL-\w+)\[(\d+)x(\d+)\]$/.exec(testId);
const viewport = { width: Number(width), height: Number(height) };
const { WEB_BASE_URL, WEB_API_URL, WEB_PRICE_API_DLL, WEB_EVIDENCE_DIR, PLAYWRIGHT_CHANNEL } = process.env;
const pricePath = "/api/v1/public/stores/demo/prices";
const longName = "El işçiliği çift sıra burgu desenli, ince zincir detaylı sarı altın bileklik";
const run = promisify(execFile);

async function open(page, path, title) {
  assert.equal((await page.goto(WEB_BASE_URL + path)).status(), 200);
  await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Panel gezinmesi" })
    .locator('[aria-current="page"]').innerText(), title);
  const layout = await page.getByRole("main").evaluate((main) => {
    const mainStyle = getComputedStyle(main);
    const mainBounds = main.getBoundingClientRect();
    const heading = main.querySelector("h1");
    const sidebar = main.parentElement.querySelector("aside");
    const sideBounds = sidebar.getBoundingClientRect();
    const nav = sidebar.querySelector("nav");
    const links = [...nav.querySelectorAll("a")].map((link) => link.getBoundingClientRect());
    return {
      display: mainStyle.display,
      justifyItems: mainStyle.justifyItems,
      heading: getComputedStyle(heading).textAlign,
      leftAligned: Math.abs(heading.getBoundingClientRect().left - mainBounds.left -
        parseFloat(mainStyle.paddingLeft)) < 0.5,
      sidebarOnLeft: sideBounds.left === 0 && sideBounds.right === mainBounds.left,
      sidebarFullHeight: sideBounds.height >= innerHeight,
      verticalNav: links.every((link, index) => index === 0 ||
        (link.left === links[index - 1].left && link.top >= links[index - 1].bottom)),
      count: document.querySelectorAll("main").length,
    };
  });
  assert.deepEqual(layout, { display: "block", justifyItems: "normal", heading: "left", leftAligned: true,
    sidebarOnLeft: true, sidebarFullHeight: true, verticalNav: true, count: 1 });
}

async function capture(page, suffix, ...locators) {
  const size = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight,
  }));
  assert.ok(size.width <= viewport.width, `Yatay taşma: ${size.width}`);
  for (const locator of locators) {
    const bounds = await locator.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.width > 0 && bounds.height > 0 &&
      bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height,
    `İçerik görüş alanı dışında: ${JSON.stringify(bounds)}`);
  }
  const filename = `${testId}-${suffix}.png`;
  await page.screenshot({ path: join(WEB_EVIDENCE_DIR, filename), animations: "disabled" });
  console.log(`${filename} | görünüm ${width}×${height} | belge ${size.width}×${size.height}`);
}

async function sale(page) {
  await open(page, "/panel", "Hızlı Satış");
  const barcode = page.getByRole("textbox", { name: "Ürün barkodu" });
  const table = page.getByRole("table", { name: "Sepet" });
  const totals = page.getByRole("region", { name: "Fiyat dökümü" });
  const payment = page.getByRole("region", { name: "Ödeme özeti" });
  assert.equal(await page.getByText("Sentetik veri", { exact: true }).count(), 1);
  assert.equal(await table.getByRole("rowheader").count(), 1);
  assert.equal(await totals.getByText("1.250,00 TL", { exact: true }).innerText(), "1.250,00 TL");

  await page.keyboard.press("Tab");
  assert.equal(await page.locator(":focus").innerText(), "İçeriğe geç");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  const focus = await barcode.evaluate((input) => {
    const styles = getComputedStyle(input);
    return { active: document.activeElement === input, ring: styles.outlineStyle, width: styles.outlineWidth };
  });
  assert.deepEqual(focus, { active: true, ring: "solid", width: "2px" });

  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("Barkod girin.").waitFor();
  await page.keyboard.type("BK-BILINMEYEN");
  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("Bu barkodla eşleşen örnek ürün bulunamadı.").waitFor();
  assert.equal(await table.getByRole("rowheader").count(), 1);
  await capture(page, "barkod-hata", table, totals, payment);

  await barcode.fill(" bk-d000002 ");
  await page.keyboard.press("Enter");
  const longRow = table.getByRole("row", { name: new RegExp(longName) });
  await longRow.waitFor();
  assert.equal(await longRow.getByRole("cell", { name: "6,284 g", exact: true }).count(), 1);
  assert.equal(await longRow.getByRole("cell", { name: "30.285,00 TL", exact: true }).count(), 1);
  const fits = await longRow.getByRole("rowheader").evaluate((cell) => {
    const range = document.createRange();
    range.selectNode(cell.firstChild);
    const bounds = cell.getBoundingClientRect();
    return [...range.getClientRects()].every((rect) => rect.right <= bounds.right && rect.bottom <= bounds.bottom);
  });
  assert.ok(fits, "Uzun ürün adı hücreye sığmalı.");
  await payment.getByLabel("Ödeme yöntemi").selectOption("Kart");
  await payment.getByText("Kart tutarı", { exact: true }).waitFor();
  assert.equal(await payment.getByText("31.535,00 TL", { exact: true }).count(), 1);
  await barcode.focus();
  await capture(page, "uzun-urun", table, totals, payment);

  await barcode.fill("BK-D000002");
  await page.keyboard.press("Enter");
  await page.getByRole("alert").getByText("Bu örnek ürün zaten sepette.").waitFor();
  assert.equal(await table.getByRole("rowheader").count(), 2);
  await longRow.getByRole("button", { name: /ürününü çıkar/ }).click();
  assert.equal(await table.getByRole("rowheader").count(), 1);
  await page.getByRole("button", { name: "Sepeti temizle" }).click();
  await table.getByText("Sepet boş", { exact: true }).waitFor();
  assert.equal(await payment.getByText("0,00 TL", { exact: true }).count(), 1);
  await capture(page, "bos-sepet", table, totals, payment);
  await page.getByRole("navigation").getByRole("link", { name: "Stok", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Stok", exact: true }).waitFor();
  await page.getByRole("navigation").getByRole("link", { name: "Hızlı Satış", exact: true }).click();
  await table.getByRole("rowheader", { name: /Gümüş kolye ucu/ }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/panel/satis");
  assert.equal(await table.getByRole("rowheader").count(), 1);

  assert.equal((await page.goto(WEB_BASE_URL + "/")).status(), 200);
  const homeHeading = page.getByRole("heading", { level: 1, name: "Bilsoft Kuyumculuk" });
  const homeLayout = await homeHeading.evaluate((heading) => ({
    display: getComputedStyle(heading.closest("main")).display,
    justifyItems: getComputedStyle(heading.closest("main")).justifyItems,
    textAlign: getComputedStyle(heading).textAlign,
  }));
  assert.deepEqual(homeLayout, { display: "grid", justifyItems: "center", textAlign: "center" });
  await capture(page, "ana-sayfa", homeHeading);

  console.log("Örnek başlangıç 1.250,00 TL. Klavyeyle 2 px odak, boş/bilinmeyen/yinelenen barkod hatası, " +
    "uzun ürün 6,284 g ve 30.285,00 TL, kart toplamı 31.535,00 TL; boş sepet 0,00 TL, yeniden açılışta 1 örnek ürün. " +
    "Menü solda, bağlantılar dikey, panel başlığı içeriğin solunda ve ana sayfa başlığı ortada.");
}

async function stock(page) {
  await open(page, "/panel/stok", "Stok");
  const table = page.getByRole("table", { name: "Stok listesi" });
  assert.equal(await page.getByText("Sentetik veri", { exact: true }).count(), 1);
  assert.deepEqual(await table.getByRole("columnheader").allTextContents(),
    ["Ürün / Barkod", "Ayar", "Fiziksel gram", "Has gram", "Adet"]);
  const row = table.getByRole("row", { name: new RegExp(longName) });
  assert.deepEqual(await row.getByRole("cell").allTextContents(), ["22 ayar", "6,284 g", "5,760 g", "1"]);
  const alignment = await row.getByRole("cell").last().evaluate((cell) => {
    const styles = getComputedStyle(cell);
    return [styles.textAlign, styles.fontVariantNumeric];
  });
  assert.deepEqual(alignment, ["right", "tabular-nums"]);
  await capture(page, "stok", table);

  const search = page.getByRole("searchbox", { name: "Ürün ara" });
  await search.fill("BK-D000002");
  await page.getByRole("status").getByText("1 ürün", { exact: true }).waitFor();
  assert.equal(await row.count(), 1);
  await search.fill("eşleşmeyen ürün");
  await table.getByText("Sonuç bulunamadı", { exact: true }).waitFor();
  await capture(page, "bos-stok", table);
  await search.fill("");
  await page.getByRole("status").getByText("4 ürün", { exact: true }).waitFor();
  console.log("Beş ayrı tablo sütunu. Uzun ad, 22 ayar / 6,284 g / 5,760 g / 1; sayılar sağa hizalı. " +
    "Arama 4 → 1 → 0 → 4 örnek ürün.");
}

async function cash(page) {
  await open(page, "/panel/kasa", "Kasa");
  const metrics = page.getByRole("region", { name: "Nakit mutabakatı" });
  const count = page.getByRole("textbox", { name: "Sayılan nakit (TL)" });
  const table = page.getByRole("table", { name: "Örnek kasa hareketleri" });
  assert.equal(await page.getByText("Sentetik veri", { exact: true }).count(), 1);
  assert.deepEqual(await metrics.locator("dt").allTextContents(), ["Beklenen", "Sayılan", "Fark"]);
  assert.deepEqual(await metrics.locator("dd").allTextContents(), ["2.000,00 TL", "1.990,00 TL", "-10,00 TL"]);
  await capture(page, "kasa", metrics, table, count);
  await count.fill("");
  assert.deepEqual(await metrics.locator("dd").allTextContents(), ["2.000,00 TL", "—", "—"]);
  await count.fill("1.99,0");
  await page.getByRole("region", { name: "Nakit sayımı" }).getByRole("alert").waitFor();
  assert.equal(await count.getAttribute("aria-invalid"), "true");
  assert.deepEqual(await metrics.locator("dd").allTextContents(), ["2.000,00 TL", "—", "—"]);
  await capture(page, "sayim-hata", metrics, table, count);
  await count.fill("2000,01");
  assert.deepEqual(await metrics.locator("dd").allTextContents(), ["2.000,00 TL", "2.000,01 TL", "+0,01 TL"]);
  await count.fill("2000,00");
  assert.deepEqual(await metrics.locator("dd").allTextContents(), ["2.000,00 TL", "2.000,00 TL", "0,00 TL"]);
  await page.reload();
  assert.equal(await count.inputValue(), "1990,00");
  console.log("2.000,00 TL beklenen, 1.990,00 TL sayılan, -10,00 TL fark. Boş ve hatalı sayımda —, " +
    "geçerli sayımda +0,01 TL ve 0,00 TL; yeniden yüklemede örnek başlangıca döndü.");
}

async function readPrice(url) {
  const response = await fetch(url + pricePath);
  assert.equal(response.status, 200);
  return (await response.json()).prices[0];
}

async function prices(page) {
  const publicEndpoint = WEB_BASE_URL + pricePath;
  const release = Promise.withResolvers();
  const intercepted = Promise.withResolvers();
  await page.route(publicEndpoint, async (route) => {
    intercepted.resolve();
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await open(page, "/panel/fiyatlar", "Fiyatlar");
  assert.equal(await page.getByText("Kamu fiyat yayını", { exact: true }).count(), 1);
  await intercepted.promise;
  const status = page.getByTestId("panel-price-status");
  const amount = page.getByTestId("panel-price-amount");
  const version = page.getByTestId("panel-price-version");
  const observed = page.getByTestId("panel-price-observed-at");
  assert.equal(await status.innerText(), "Yükleniyor");
  release.resolve();
  await status.getByText("UNAVAILABLE", { exact: true }).waitFor();
  assert.deepEqual([await amount.innerText(), await version.innerText(), await observed.innerText()], ["—", "—", "—"]);
  const initial = await readPrice(WEB_API_URL);
  assert.equal(initial.status, "UNAVAILABLE");
  assert.deepEqual(await readPrice(WEB_BASE_URL), initial);
  await capture(page, "unavailable", amount, status, observed, version);

  const observedAt = new Date(Date.now() - 77_000).toISOString();
  const { stdout } = await run("dotnet", [
    WEB_PRICE_API_DLL, "pricing", "rate", "a0000000-0000-4000-8000-000000000001", "1", "5000", observedAt,
  ]);
  assert.deepEqual(JSON.parse(stdout), { status: "published", ruleVersion: 1, publicationVersion: 1 });
  await status.getByText("FRESH", { exact: true }).waitFor({ timeout: 8_000 });
  const api = await readPrice(WEB_API_URL);
  assert.deepEqual(await readPrice(WEB_BASE_URL), api);
  assert.deepEqual([api.status, api.amount, api.publicationVersion], ["FRESH", "5050.00", 1]);
  assert.equal(Date.parse(api.observedAt), Date.parse(observedAt));
  assert.equal(await observed.locator("time").getAttribute("datetime"), api.observedAt);
  assert.match(await observed.innerText(), /TSİ$/);
  assert.equal(await amount.innerText(), "5.050,00");
  assert.equal(await version.innerText(), "1");
  await capture(page, "fresh", amount, status, observed, version);
  await status.getByText("STALE", { exact: true }).waitFor({ timeout: 16_000 });
  assert.equal(await amount.innerText(), "5.050,00");
  assert.equal(await version.innerText(), "1");
  assert.equal(await observed.locator("time").getAttribute("datetime"), api.observedAt);
  await capture(page, "stale", amount, status, observed, version);

  await page.route(publicEndpoint, (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.reload();
  await page.getByText("Kamu fiyat yayınına ulaşılamadı. Yeniden denenecek.").waitFor();
  assert.equal(await status.innerText(), "UNAVAILABLE");
  assert.deepEqual([await amount.innerText(), await version.innerText(), await observed.innerText()], ["—", "—", "—"]);
  await capture(page, "http-503", amount, status, observed, version);
  console.log(`Yükleniyor → UNAVAILABLE → FRESH 5.050,00 TL / v1 / ${api.observedAt} → aynı yayın STALE. ` +
    "İlk 503 sonrasında UNAVAILABLE, boş alanlar ve bağlantı açıklaması.");
}

const cases = { "PANEL-SALE": sale, "PANEL-STOCK": stock, "PANEL-CASH": cash, "PANEL-PRICES": prices };
await mkdir(WEB_EVIDENCE_DIR, { recursive: true });
const browser = await chromium.launch(PLAYWRIGHT_CHANNEL ? { channel: PLAYWRIGHT_CHANNEL } : {});
console.log(`${testId} | Playwright ${require("playwright/package.json").version} | Chromium ${browser.version()}`);
try {
  const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  await signIn(page, WEB_BASE_URL, "A · Makas yöneticisi", "/panel");
  await page.getByRole("combobox", { name: "Şube" }).waitFor();
  const forbidden = [];
  const pageErrors = [];
  context.on("request", (request) => {
    const url = new URL(request.url());
    const session = url.pathname === "/api/panel/session";
    const priceRead = scenario === "PANEL-PRICES" &&
      [pricePath, "/api/panel/branches/1/price-rule"].includes(url.pathname);
    if (request.method() !== "GET" || (url.pathname.startsWith("/api/") && !session && !priceRead)) {
      forbidden.push(`${request.method()} ${url.pathname}`);
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    await cases[scenario](page);
    assert.deepEqual(forbidden, []);
    assert.deepEqual(pageErrors, []);
    console.log("Panel önizlemelerinde yazım gönderilmedi. Oturum, kamu fiyatı ve kural okumaları beklenen yollarla sınırlı.");
    await context.tracing.stop();
  } catch (error) {
    await context.tracing.stop({ path: join(WEB_EVIDENCE_DIR, `${testId}-trace.zip`) });
    throw error;
  } finally {
    await context.close();
  }
} finally {
  await browser.close();
}
