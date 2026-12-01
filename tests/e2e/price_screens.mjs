import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const run = promisify(execFile);
const [testId] = process.argv.slice(2);
const { WEB_BASE_URL, WEB_API_URL, WEB_PRICE_API_DLL, WEB_EVIDENCE_DIR, PLAYWRIGHT_CHANNEL } = process.env;
const pricePath = "/api/v1/public/stores/demo/prices";
const screens = [
  { name: "TV", path: "/tv", viewport: { width: 1920, height: 1080 }, aspect: "16x9" },
  { name: "Vitrin", path: "/vitrin", viewport: { width: 900, height: 1600 }, aspect: "9x16" },
];
const fresh = { amount: "5050.00", version: "1", status: "FRESH" };

function readPrice(page) {
  return page.evaluate(() => ({
    amount: document.querySelector('[data-testid="price-amount"]').textContent,
    version: document.querySelector('[data-testid="price-version"]').textContent,
    status: document.querySelector('[data-testid="price-status"]').textContent,
    observed: document.querySelector('[data-testid="price-observed-at"] time')?.dateTime ?? null,
  }));
}

async function waitForPrice(page, expected, timeout = 10_000) {
  await page.waitForFunction(({ amount, version, status }) =>
    document.querySelector('[data-testid="price-amount"]')?.textContent === amount &&
    document.querySelector('[data-testid="price-version"]')?.textContent === version &&
    document.querySelector('[data-testid="price-status"]')?.textContent === status,
  expected, { timeout });
  return performance.now();
}

function isPriceRequest(request) {
  return request.url() === WEB_BASE_URL + pricePath && request.method() === "GET";
}

async function openScreen(browser, screen) {
  const context = await browser.newContext({ viewport: screen.viewport });
  const page = await context.newPage();
  const requests = [];
  page.on("request", (request) => {
    if (isPriceRequest(request)) requests.push(performance.now());
  });
  const firstRead = page.waitForResponse((response) => isPriceRequest(response.request()));
  const opened = performance.now();
  assert.equal((await page.goto(WEB_BASE_URL + screen.path)).status(), 200);
  const response = await firstRead;
  assert.equal(response.status(), 200);
  assert.equal(response.headers()["cache-control"], "no-store");
  const initial = (await response.json()).prices[0];
  return { ...screen, context, page, initial, opened, requests };
}

async function readApi() {
  const response = await fetch(WEB_API_URL + pricePath);
  assert.equal(response.status, 200);
  return (await response.json()).prices[0];
}

async function changePrice(command, first, second, expected) {
  const { stdout } = await run("dotnet", [
    WEB_PRICE_API_DLL, "pricing", command, "a0000000-0000-4000-8000-000000000001", "1", first, second,
  ]);
  assert.deepEqual(JSON.parse(stdout), { status: expected, ruleVersion: command === "rule" ? 2 : 1,
    publicationVersion: 2 });
  console.log(`PostgreSQL operatör komutu (${command}) = ${stdout.trim()}`);
}

async function firstRead(displays) {
  const api = await readApi();
  await Promise.all(displays.map(async ({ page, name, initial, opened, requests }) => {
    await waitForPrice(page, fresh);
    assert.deepEqual(initial, api);
    assert.equal((await readPrice(page)).observed, api.observedAt);
    assert.notEqual(await page.getByTestId("price-observed-at").innerText(), "—");
    const initialMs = requests[0] - opened;
    assert.ok(initialMs < 4_000, `${name} ilk sorgu: ${initialMs} ms`);
    await page.waitForResponse((response) => isPriceRequest(response.request()) && response.ok(),
      { timeout: 7_000 });
    const cadence = requests[1] - requests[0];
    assert.ok(cadence >= 4_800 && cadence <= 5_600, `${name} sorgu aralığı: ${cadence} ms`);
    console.log(`${name}: ilk REST ${initialMs.toFixed(1)} ms, sorgu aralığı ${cadence.toFixed(1)} ms`,
      await readPrice(page));
  }));
}

async function refreshRule(displays) {
  const tracked = await Promise.all(displays.map(async ({ page, name }) => {
    await waitForPrice(page, fresh);
    return { page, name, before: await readPrice(page) };
  }));
  assert.equal(tracked[0].before.observed, tracked[1].before.observed);

  const started = performance.now();
  await Promise.all([
    changePrice("rule", "1", "0.02", "updated"),
    ...tracked.map(async ({ page, name, before }) => {
      const arrived = await waitForPrice(page, { amount: "5100.00", version: "2", status: "FRESH" });
      const time = arrived - started;
      assert.ok(time <= 10_000, `${name}: ${time} ms > 10.000 ms`);
      const after = await readPrice(page);
      assert.equal(after.observed, before.observed);
      console.log(`${name}: yayın değişimi ${time.toFixed(1)} ms / hedef ≤ 10000 ms`, { before, after });
    }),
  ]);
  const api = await readApi();
  assert.deepEqual([api.amount, api.publicationVersion, api.observedAt], ["5100.00", 2, tracked[0].before.observed]);

  await mkdir(WEB_EVIDENCE_DIR, { recursive: true });
  for (const { page, aspect, viewport, name } of displays) {
    for (const field of ["amount", "status", "observed-at", "version"]) {
      const box = await page.getByTestId(`price-${field}`).boundingBox();
      assert.ok(box && box.x >= 0 && box.y >= 0 &&
        box.x + box.width <= viewport.width && box.y + box.height <= viewport.height,
      `${name}: ${field} görüş alanında olmalı`);
    }
    const path = join(WEB_EVIDENCE_DIR, `WEB-02-${aspect}.png`);
    await page.screenshot({ path });
    console.log(`${name}: ${viewport.width}×${viewport.height} ekran görüntüsü kaydedildi.`);
  }
}

async function expireOffline(displays, recover) {
  await Promise.all(displays.map(({ page }) => waitForPrice(page, fresh)));
  const before = await readApi();
  await Promise.all(displays.map(({ context }) => context.setOffline(true)));
  await Promise.all(displays.map(async ({ page, name }) => {
    await waitForPrice(page, { ...fresh, status: "STALE" }, 17_000);
    assert.equal((await readPrice(page)).observed, before.observedAt);
    const expiryDelta = Date.now() - Date.parse(before.freshUntil);
    assert.ok(expiryDelta >= -1_000 && expiryDelta < 1_500, `${name} son kullanma sapması: ${expiryDelta} ms`);
    console.log(`${name}: çevrimdışı STALE, freshUntil farkı ${expiryDelta} ms, yayın 1`);
  }));
  if (!recover) return;

  await changePrice("rate", "6000", new Date().toISOString(), "published");
  const api = await readApi();
  await Promise.all(displays.map(async ({ page, name, context }) => {
    assert.equal((await readPrice(page)).status, "STALE");
    await page.evaluate(() => {
      window.addEventListener("online", () => { window.reconnectedAt = performance.now(); }, { once: true });
    });
    const nextRead = page.waitForResponse((response) => isPriceRequest(response.request()) && response.ok());
    const online = performance.now();
    await context.setOffline(false);
    const response = (await (await nextRead).json()).prices[0];
    assert.equal(response.observedAt, api.observedAt);
    const visible = await waitForPrice(page, { amount: "6060.00", version: "2", status: "FRESH" }, 3_000);
    assert.equal(await page.evaluate(() => typeof window.reconnectedAt), "number");
    assert.equal((await readPrice(page)).observed, api.observedAt);
    assert.ok(visible - online < 3_000);
    console.log(`${name}: çevrimiçi REST sonrası ${(visible - online).toFixed(1)} ms`, await readPrice(page));
  }));
}

async function delayedResponse(displays) {
  await Promise.all(displays.map(({ page }) => waitForPrice(page, fresh)));
  const pending = await Promise.all(displays.map(async ({ page, name }) => {
    const release = Promise.withResolvers();
    const captured = Promise.withResolvers();
    await page.route(WEB_BASE_URL + pricePath, async (route) => {
      try {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        const price = (await response.json()).prices[0];
        assert.deepEqual([price.amount, price.publicationVersion], ["5050.00", 1]);
        captured.resolve();
        await release.promise;
        await route.fulfill({ response });
      } catch (error) {
        captured.reject(error);
        throw error;
      }
    }, { times: 1 });
    return { page, name, captured, release };
  }));
  try {
    await Promise.race([
      Promise.all(pending.map(({ captured }) => captured.promise)),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Eski HTTP yanıtı alınamadı")), 7_000).unref()),
    ]);
    await changePrice("rule", "1", "0.02", "updated");
    await Promise.all(pending.map(async ({ page, name, release }) => {
      await waitForPrice(page, { amount: "5100.00", version: "2", status: "FRESH" });
      await page.evaluate(() => {
        const board = document.querySelector("main section");
        window.priceHistory = [];
        new MutationObserver(() => {
          window.priceHistory.push(board.querySelector('[data-testid="price-version"]').textContent);
        }).observe(board, { subtree: true, childList: true, characterData: true });
      });
      const late = page.waitForResponse(async (response) =>
        isPriceRequest(response.request()) && response.ok() &&
        (await response.json()).prices[0].publicationVersion === 1,
      { timeout: 3_000 });
      release.resolve();
      await (await late).finished();
      // Observe the UI through the next poll, including any transient rollback.
      await page.waitForResponse((response) => isPriceRequest(response.request()) && response.ok());
      const history = await page.evaluate(() => window.priceHistory);
      assert.ok(history.every((version) => version === "2"), `${name}: ${history}`);
      assert.deepEqual(await readPrice(page), {
        amount: "5100.00", version: "2", status: "FRESH", observed: (await readApi()).observedAt,
      });
      console.log(`${name}: gerçek HTTP v1, v2'den sonra ulaştı; görünüm 5100.00 / v2 olarak kaldı.`);
    }));
  } finally {
    for (const { release } of pending) release.resolve();
  }
}

async function unavailable(displays) {
  const api = await readApi();
  for (const { page, name, initial } of displays) {
    assert.deepEqual(initial, api);
    assert.equal(initial.status, "UNAVAILABLE");
    assert.deepEqual([initial.amount, initial.observedAt, initial.publicationVersion], [null, null, null]);
    await waitForPrice(page, { amount: "—", version: "—", status: "UNAVAILABLE" });
    assert.equal(await page.getByTestId("price-observed-at").innerText(), "—");
    assert.equal((await readPrice(page)).observed, null);
    console.log(`${name}: HTTP 200 UNAVAILABLE`, await readPrice(page));
  }
}

const cases = {
  "WEB-01": firstRead,
  "WEB-02": refreshRule,
  "WEB-03": (displays) => expireOffline(displays, false),
  "WEB-04[older-http]": delayedResponse,
  "WEB-04[reconnect]": (displays) => expireOffline(displays, true),
  "WEB-05": unavailable,
};
const browser = await chromium.launch({ channel: PLAYWRIGHT_CHANNEL });
try {
  console.log(`${testId} | Playwright ${require("playwright/package.json").version} | Chromium ${browser.version()}`);
  const displays = await Promise.all(screens.map((screen) => openScreen(browser, screen)));
  await cases[testId](displays);
} finally {
  await browser.close();
}
