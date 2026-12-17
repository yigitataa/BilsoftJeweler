import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const [base, evidence] = process.argv.slice(2);
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
const now = new Date().toISOString();
const prices = [
  ["XAU_FINE_GRAM", "Has Gram Altın", 5050],
  ["XAU_FULL", "Tam Altın", 33800],
  ["XAU_QUARTER", "Çeyrek Altın", 8220],
  ["USD_TRY", "USD/TRY", 35],
].flatMap(([symbol, name, value]) => ["BUY", "SELL"].map((direction, i) => ({
  symbol, name, unit: symbol === "USD_TRY" ? "TRY_PER_USD" : symbol === "XAU_FINE_GRAM" ? "TRY_PER_FINE_GRAM" : "TRY_PER_PIECE",
  direction, status: "FRESH", amount: (value - 1 + i).toFixed(2), publicationVersion: 1,
  observedAt: now, freshUntil: new Date(Date.now() + 90000).toISOString(),
})));
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.route("**/api/v2/public/stores/*/prices", route => route.fulfill({ json: { serverTime: now, prices } }));
  await page.route("**/api/v2/public/stores/*/tv", route => route.fulfill({ json: [] }));
  const shot = name => page.screenshot({ path: evidence + "/" + name + ".png" });
  await page.goto(base + "/tv");
  const board = page.getByLabel("Altın fiyatları");
  await page.getByText("5.050,00").waitFor();
  assert.deepEqual(await board.locator("h1,h2").allTextContents(), ["Has Gram Altın", "Tam Altın", "Çeyrek Altın"]);
  await page.waitForTimeout(1000);
  await shot("prices");
  console.log("TV[1920x1080] üç altın sütunu");
  await page.setViewportSize({ width: 1920, height: 120 });
  await page.goto(base + "/vitrin");
  const rows = page.locator("[data-symbol]");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 4);
  const x = (await rows.first().boundingBox()).x;
  await page.waitForTimeout(1100);
  for (const box of await rows.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()))) {
    assert.ok(box.y >= 0 && box.bottom <= 120);
  }
  assert.ok((await rows.first().boundingBox()).x < x - 40);
  await shot("strip");
  console.log("OLED[1920x120] dört kalem sola kaydı, taşma yok");
  await page.setViewportSize({ width: 1280, height: 720 });
  prices[0].status = "STALE";
  await page.goto(base + "/tv/demo-b");
  await page.getByText("Son bilinen fiyat").waitFor();
  await page.waitForTimeout(1000);
  await shot("stale");
  const label = await page.getByText("Son bilinen fiyat").boundingBox();
  const amount = await page.getByText("5.049,00").boundingBox();
  assert.ok(label.y + label.height <= amount.y);
  console.log("TV[1280x720] eski fiyat uyarısı tutarın üzerinde");
  await page.route("**/api/v2/public/stores/demo-b/prices", route => route.fulfill({ status: 503 }));
  await page.goto(base + "/tv/demo-b");
  await page.getByText(/Bağlantı kesildi/).waitFor();
  assert.equal(await page.getByText("—", { exact: true }).count(), 6);
  console.log("TV[503] bağlantı uyarısı ve altı boş alan");
} finally {
  await browser.close();
}
