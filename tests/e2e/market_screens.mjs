import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { signIn } from "./panel_sign_in.mjs";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const [id] = process.argv.slice(2);
const { WEB_BASE_URL: web, WEB_EVIDENCE_DIR: evidence, PLAYWRIGHT_CHANNEL } = process.env;
const [, width, height] = /^PANEL-MARKET\[(\d+)x(\d+)\]$/.exec(id);
const panelViewport = { width: Number(width), height: Number(height) };
const row = (page, symbol) => page.locator(`[data-symbol="${symbol}"]`);
const waitText = (locator, text, timeout = 9_000) => locator.getByText(text, { exact: true }).waitFor({ timeout });
const browser = await chromium.launch(PLAYWRIGHT_CHANNEL ? { channel: PLAYWRIGHT_CHANNEL } : {});
const context = await browser.newContext({ viewport: panelViewport, ignoreHTTPSErrors: true });
const publicContext = await browser.newContext();
const page = await context.newPage();
const tv = await publicContext.newPage();
const vitrin = await publicContext.newPage();
await tv.setViewportSize({ width: 1920, height: 1080 });
await vitrin.setViewportSize({ width: 900, height: 1600 });
await mkdir(evidence, { recursive: true });
await context.tracing.start({ screenshots: true, snapshots: true });
await publicContext.tracing.start({ screenshots: true, snapshots: true });

async function onScreens(action) {
  await Promise.all([tv, vitrin].map(action));
}

async function compareRows() {
  const symbols = p => p.locator("[data-symbol]").evaluateAll(nodes => nodes.map(n => n.dataset.symbol));
  assert.deepEqual(await symbols(tv), ["XAU_FINE_GRAM", "XAU_FULL", "XAU_QUARTER"]);
  assert.equal((await symbols(vitrin)).length, 7);
  for (const symbol of await symbols(tv)) {
    assert.deepEqual(await row(tv, symbol).locator("b").allTextContents(),
      await row(vitrin, symbol).locator("b").allTextContents());
  }
}

try {
  await Promise.all([
    signIn(page, web, "A · Makas yöneticisi", "/panel/fiyatlar"),
    tv.goto(web + "/tv"),
    vitrin.goto(web + "/vitrin/demo"),
  ]);
  await onScreens(async (display) => {
    await waitText(row(display, "XAU_FINE_GRAM"), "5.050,00");
    await waitText(row(display, "XAU_QUARTER"), "8.218,97");
    assert.equal(await display.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
  await waitText(row(vitrin, "XAG_GRAM").locator('[data-direction="BUY"]'), "Veri bağlantısı kontrol ediliyor");
  await waitText(row(vitrin, "USD_TRY"), "34,30");
  await row(vitrin, "EUR_TRY").locator('[data-direction="SELL"][data-state="UNAVAILABLE"]').waitFor();
  await compareRows();
  await waitText(row(page, "XAG_GRAM").locator('[data-direction="SELL"]'), "CHECKING");
  await waitText(row(page, "EUR_TRY").locator('[data-direction="BUY"]'), "UNAVAILABLE");
  await waitText(row(page, "XAU_QUARTER").locator('[data-direction="BUY"]'), "Onaylı ziynet kuralı");
  await tv.screenshot({ path: join(evidence, "tv-mixed.png") });
  await vitrin.screenshot({ path: join(evidence, "vitrin-mixed.png") });
  await page.screenshot({ path: join(evidence, "panel-mixed.png"), fullPage: true });
  console.log("TV üç, vitrin yedi kalem gösterdi. Altın ve USD FRESH, gümüş CHECKING, EUR UNAVAILABLE.");

  await page.getByRole("button", { name: "Manuel fiyat gir", exact: true }).click();
  await page.getByLabel("Yön", { exact: true }).selectOption("SELL");
  assert.equal(await page.getByLabel("Birim", { exact: true }).inputValue(), "TL / has g");
  await page.getByLabel("Tutar", { exact: true }).fill("5222,50");
  await page.getByLabel("Gerekçe", { exact: true }).fill("Sentetik vitrin denemesi 09");
  await page.getByLabel("Geçerlilik (saniye)", { exact: true }).fill("13");
  await page.getByRole("button", { name: "Manuel fiyatı kaydet", exact: true }).click();
  await page.getByText("Manuel fiyat kaydedildi.", { exact: true }).waitFor();
  await waitText(page.getByTestId("panel-price-amount"), "5.222,50");
  await onScreens(async (display) => {
    await waitText(row(display, "XAU_FINE_GRAM"), "5.222,50");
    await waitText(row(display, "XAU_FINE_GRAM"), "Manuel");
    assert.equal(await display.getByText("Sentetik vitrin denemesi 09").count(), 0);
  });
  await publicContext.setOffline(true);
  await onScreens(async (display) => {
    await display.locator('[data-testid="price-amount"][data-status="UNAVAILABLE"][data-amount="—"]').waitFor({
      state: "attached", timeout: 16_000,
    });
  });
  await publicContext.setOffline(false);
  await onScreens((display) => display.locator('[data-testid="price-amount"][data-amount="5050.00"]').waitFor({ state: "attached", timeout: 9000 }));
  await waitText(page.getByTestId("panel-price-amount"), "5.050,00");
  console.log("13 s manuel has gram satışı, çevrimdışı bitişte boş UNAVAILABLE, dönüşte 5050.00 FRESH.");

  await page.getByRole("checkbox", { name: "EUR/TRY kamu yayını" }).uncheck();
  await page.getByRole("button", { name: "Yayın seçimini kaydet" }).click();
  await page.getByText("Yayın seçimi kaydedildi.", { exact: true }).waitFor();
  await onScreens((display) => row(display, "EUR_TRY").waitFor({ state: "detached", timeout: 9_000 }));
  assert.equal(await row(page, "EUR_TRY").count(), 1);
  const branchB = await publicContext.newPage();
  await branchB.goto(web + "/vitrin/demo-b");
  await waitText(row(branchB, "XAU_FINE_GRAM"), "6.120,00");
  await row(branchB, "EUR_TRY").locator('[data-direction="BUY"][data-state="UNAVAILABLE"]').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log("A’da EUR gizlendi, panelde erişilebilir kaldı. B’de EUR görünür ve has gram satış 6120.00.");
  await context.tracing.stop();
  await publicContext.tracing.stop();
} catch (error) {
  await context.tracing.stop({ path: join(evidence, "panel-trace.zip") });
  await publicContext.tracing.stop({ path: join(evidence, "public-trace.zip") });
  throw error;
} finally {
  await browser.close();
}
