import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";

// Playwright bağımlılığını web paketinden yükle. Test süreçleri sunucu ve kanıt adreslerini ortamdan alır.
const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const run = promisify(execFile);
const [testId] = process.argv.slice(2);
const { WEB_BASE_URL, WEB_API_URL, WEB_PRICE_API_DLL, WEB_EVIDENCE_DIR, PLAYWRIGHT_CHANNEL } = process.env;
const pricePath = "/api/v2/public/stores/demo/prices";
const goldSell = (payload) => payload.prices.find(({ symbol, direction }) =>
  symbol === "XAU_FINE_GRAM" && direction === "SELL");
// Yatay TV ve dikey vitrin için tarayıcı görünüm boyutları.
const screens = [
  { name: "TV", path: "/tv", viewport: { width: 1920, height: 1080 }, aspect: "16x9" },
  { name: "Vitrin", path: "/vitrin", viewport: { width: 900, height: 1600 }, aspect: "9x16" },
];
const fresh = { amount: "5050.00", version: "1", status: "FRESH" };
const contexts = new Map();

// Ekranın gerçek DOM alanlarından tutar, sürüm, durum ve kaynak zamanını okur.
function readPrice(page) {
  return page.getByTestId("price-amount").evaluate(({ dataset }) => ({
    amount: dataset.amount, version: dataset.version, status: dataset.status, observed: dataset.observed ?? null,
  }));
}

async function waitForPrice(page, expected, timeout = 10_000) {
  await page.waitForFunction(({ amount, version, status }) => {
    const value = document.querySelector('[data-testid="price-amount"]')?.dataset;
    return value?.amount === amount && value.version === version && value.status === status;
  }, expected, { timeout });
  return performance.now();
}

// Yalnız ilgili fiyat adresine gönderilen GET isteklerini zamanlama ve yanıt kontrollerine kat.
function isPriceRequest(request) {
  return request.url() === WEB_BASE_URL + pricePath && request.method() === "GET";
}

// Bağımsız tarayıcı bağlamı açar, trace başlatır ve ilk fiyat sorgusunun gerçek HTTP yanıtını kaydeder.
async function openScreen(browser, screen) {
  const context = await browser.newContext({ viewport: screen.viewport });
  await context.tracing.start({ screenshots: true, snapshots: true });
  contexts.set(screen.aspect, context);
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
  const initial = goldSell(await response.json());
  return { ...screen, context, page, initial, opened, requests };
}

// Ekranla karşılaştırmak üzere doğrudan ASP.NET Core kamu yanıtını okur.
async function readApi() {
  const response = await fetch(WEB_API_URL + pricePath);
  assert.equal(response.status, 200);
  return goldSell(await response.json());
}

// Sentetik şubede gerçek operatör komutunu çalıştırır. JSON durumu ve artan yayın sürümü doğrulanır.
async function changePrice(command, first, second, expected) {
  const { stdout } = await run("dotnet", [
    WEB_PRICE_API_DLL, "pricing", command, "a0000000-0000-4000-8000-000000000001", "1", first, second,
  ]);
  assert.deepEqual(JSON.parse(stdout), { status: expected, ruleVersion: command === "rule" ? 2 : 1,
    publicationVersion: 2 });
  console.log(`PostgreSQL operatör komutu (${command}) = ${stdout.trim()}`);
}

// İki ekrandaki ilk tutarı API ile karşılaştırır. İlk sorgu hızını ve beş saniyelik periyodu ölçer.
async function firstRead(displays) {
  const api = await readApi();
  await Promise.all(displays.map(async ({ page, name, initial, opened, requests }) => {
    await waitForPrice(page, fresh);
    assert.deepEqual(initial, api);
    assert.equal(initial.symbol, "XAU_FINE_GRAM");
    assert.equal(initial.unit, "TRY_PER_FINE_GRAM");
    assert.equal(initial.direction, "SELL");
    assert.equal(await page.getByRole("heading", { level: 1 }).innerText(), "Has Gram Altın");
    assert.equal((await readPrice(page)).observed, api.observedAt);
    assert.notEqual((await readPrice(page)).observed, null);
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

// Makas değişimine iki ekranın verdiği tepkiyi ölçer. Kaynak zamanı ile yeni fiyat ve sürüm birlikte kontrol edilir.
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

  await Promise.all(displays.map((display) => captureViewport(display, `WEB-02-${display.aspect}.png`)));
}

// Metnin sınırlarını görünür alanla karşılaştırır ve senaryo için PNG kanıtı alır.
async function captureViewport({ page, viewport, name }, filename) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: yatay taşma`);
  const amount = page.getByTestId("price-amount");
  await amount.waitFor({ timeout: 22000 });
  // Uzun vitrin döngüsünde has gramın bir sonraki geçişine ilerle.
  if (name === "Vitrin" && (testId === "WEB-FLOW" || testId.startsWith("WEB-GOLD"))) {
    await amount.evaluate((element) => {
      const track = element.closest("section").firstElementChild;
      const animation = track.getAnimations()[0];
      animation.pause();
      animation.currentTime = 0;
      const shift = Math.abs(parseFloat(getComputedStyle(track).getPropertyValue("--shift")));
      const distance = Math.max(0, element.getBoundingClientRect().right - innerWidth + 30);
      if (shift > 0) animation.currentTime = distance / shift * animation.effect.getTiming().duration;
    });
  }
  await page.waitForFunction(() => {
    const box = document.querySelector('[data-testid="price-amount"]').getBoundingClientRect();
    return box.width > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
  }, null, { timeout: 30000 });
  assert.match(await amount.innerText(), /^([0-9.]+,\d{2}|—)$/);
  await page.screenshot({ path: join(WEB_EVIDENCE_DIR, filename) });
  console.log(`${name}: ${viewport.width}×${viewport.height} ekran görüntüsü ${filename}`);
}

// Seçilen tek ekranda fiyatı bekler ve çözünürlük kontrolünü çalıştırır.
async function viewport([display]) {
  await waitForPrice(display.page, fresh);
  console.log(`${display.name}:`, await readPrice(display.page));
  await captureViewport(display, `WEB-05-${display.aspect}.png`);
}

// Ağ yokken önceki tutarın CHECKING olmasını ve isteğe bağlı yeniden bağlanmada yeni yayının görünmesini sınar.
async function expireOffline(displays, recover) {
  await Promise.all(displays.map(({ page }) => waitForPrice(page, fresh)));
  const before = await readApi();
  await Promise.all(displays.map(({ context }) => context.setOffline(true)));
  await Promise.all(displays.map(async ({ page, name }) => {
    await waitForPrice(page, { ...fresh, status: "CHECKING" }, 17_000);
    assert.equal((await readPrice(page)).observed, before.observedAt);
    const expiryDelta = Date.now() - Date.parse(before.freshUntil);
    assert.ok(expiryDelta >= -1_000 && expiryDelta < 1_500, `${name} son kullanma sapması: ${expiryDelta} ms`);
    console.log(`${name}: çevrimdışı CHECKING, freshUntil farkı ${expiryDelta} ms, yayın 1`);
  }));
  if (!recover) return;

  await changePrice("rate", "6000", new Date().toISOString(), "published");
  const api = await readApi();
  await Promise.all(displays.map(async ({ page, name, context }) => {
    assert.equal((await readPrice(page)).status, "CHECKING");
    await page.evaluate(() => {
      window.addEventListener("online", () => { window.reconnectedAt = performance.now(); }, { once: true });
    });
    const nextRead = page.waitForResponse((response) => isPriceRequest(response.request()) && response.ok());
    const online = performance.now();
    await context.setOffline(false);
    const response = goldSell(await (await nextRead).json());
    assert.equal(response.observedAt, api.observedAt);
    const visible = await waitForPrice(page, { amount: "6060.00", version: "2", status: "FRESH" }, 3_000);
    assert.equal(await page.evaluate(() => typeof window.reconnectedAt), "number");
    assert.equal((await readPrice(page)).observed, api.observedAt);
    assert.ok(visible - online < 3_000);
    console.log(`${name}: çevrimiçi REST sonrası ${(visible - online).toFixed(1)} ms`, await readPrice(page));
  }));
}

// İlk yayın sürümünün HTTP yanıtını bekletir, ikinci sürüm görünür olduktan sonra bırakır ve ekranın eski sürüme dönmediğini sınar.
async function delayedResponse(displays) {
  await Promise.all(displays.map(({ page }) => waitForPrice(page, fresh)));
  const pending = await Promise.all(displays.map(async ({ page, name }) => {
    const release = Promise.withResolvers();
    const captured = Promise.withResolvers();
    await page.route(WEB_BASE_URL + pricePath, async (route) => {
      try {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        const payload = await response.json();
        const price = goldSell(payload);
        assert.deepEqual([price.amount, price.publicationVersion], ["5050.00", 1]);
        captured.resolve();
        await release.promise;
        await route.fulfill({ json: payload, headers: { "x-test-held-publication": "1" } });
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
          window.priceHistory.push(board.querySelector('[data-testid="price-amount"]').dataset.version);
        }).observe(board, { subtree: true, childList: true, characterData: true });
      });
      // Serbest bırakılan yanıtın gerçekten v1 olduğunu ve sonraki sorguya dek görünümün v2 kaldığını doğrula.
      const late = page.waitForResponse((response) =>
        isPriceRequest(response.request()) && response.ok() && response.headers()["x-test-held-publication"] === "1",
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

// Henüz snapshot bulunmayan şubenin boş fiyat alanlarını ve UNAVAILABLE durumunu iki ekranda kontrol eder.
async function unavailable(displays) {
  const api = await readApi();
  for (const { page, name, initial } of displays) {
    assert.deepEqual(initial, api);
    assert.equal(initial.status, "UNAVAILABLE");
    assert.deepEqual([initial.amount, initial.observedAt, initial.publicationVersion], [null, null, null]);
    await waitForPrice(page, { amount: "—", version: "—", status: "UNAVAILABLE" });
    assert.equal((await readPrice(page)).observed, null);
    assert.equal(await page.getByTestId("price-amount").textContent(), "—");
    console.log(`${name}: HTTP 200 UNAVAILABLE`, await readPrice(page));
  }
}

async function goldApiPublication(displays, refresh) {
  const first = await readApi();
  const original = { amount: "5265.00", version: "1", status: "FRESH", observed: first.observedAt };
  assert.deepEqual([first.symbol, first.unit, first.direction, first.status],
    ["XAU_FINE_GRAM", "TRY_PER_FINE_GRAM", "SELL", "FRESH"]);
  for (const { page, initial, name } of displays) {
    assert.deepEqual(initial, first);
    await waitForPrice(page, original);
    assert.deepEqual(await readPrice(page), original);
    console.log(`${name} ilk GoldAPI yayını`, original);
  }

  if (refresh) await writeFile(process.env.WEB_GOLD_REFRESH_PATH, "refresh");
  const final = refresh ? { amount: "5355.00", version: "2", status: "FRESH" } : { ...original, status: "CHECKING" };
  await Promise.all(displays.map(({ page }) => waitForPrice(page, final, 20_000)));
  if (!refresh) await new Promise((resolve) => setTimeout(resolve, 250));
  const api = await readApi();
  assert.deepEqual([api.amount, String(api.publicationVersion), api.status], [final.amount, final.version, final.status]);
  assert.equal(refresh, Date.parse(api.observedAt) > Date.parse(first.observedAt));
  for (const { page, name } of displays) {
    const observed = await readPrice(page);
    assert.deepEqual(observed, { ...final, observed: api.observedAt });
    console.log(`${name} son GoldAPI yayını`, observed);
  }
  await Promise.all(displays.map((display) => captureViewport(display, `${testId}-${display.aspect}.png`)));
}

// Katalog kimliğini senaryoya bağlar. Kontrollü hata yalnız ayrı CI denemesinde seçilir.
const cases = {
  "WEB-01": firstRead,
  "WEB-02": refreshRule,
  "WEB-03": (displays) => expireOffline(displays, false),
  "WEB-04[older-http]": delayedResponse,
  "WEB-04[reconnect]": (displays) => expireOffline(displays, true),
  "WEB-05": unavailable,
  "WEB-05[16x9]": viewport,
  "WEB-05[9x16]": viewport,
  "WEB-FLOW": async (displays) => {
    const first = await readApi();
    for (const status of ["WAITING", "STALE", "FRESH"]) {
      if (status === "STALE") await writeFile(process.env.WEB_GOLD_REFRESH_PATH, "refresh");
      if (status === "FRESH") {
        await run("psql", ["-h", process.env.WEB_TEST_DB, "-p", "55432", "-d", "pricing_test", "-X", "-v", "ON_ERROR_STOP=1", "-c",
          "ALTER TABLE pricing.rate_snapshot DROP CONSTRAINT flow_delay"]);
        await writeFile(join(process.env.WEB_TEST_DB, "flow-recover"), "1");
      }
      const updated = status === "FRESH";
      const expected = { amount: updated ? "5355.00" : "5265.00", version: updated ? "2" : "1", status };
      await Promise.all(displays.map(({page}) => waitForPrice(page, expected, 22000)));
      const api = await readApi();
      assert.equal(api.status, status);
      assert.equal(Date.parse(api.observedAt) > Date.parse(first.observedAt), updated);
      for (const display of displays) {
        assert.deepEqual(await readPrice(display.page), { ...expected, observed: api.observedAt });
        await captureViewport(display, `flow-${status}-${display.aspect}.png`);
        console.log(display.name, expected);
      }
    }
  },
  "WEB-GOLD[refresh]": (displays) => goldApiPublication(displays, true),
  "WEB-GOLD[retention]": (displays) => goldApiPublication(displays, false),
  "S-03[playwright-failure]": async ([{ page }]) => {
    assert.equal(await page.title(), "Kontrollü CI hatası", "Playwright CI failure probe");
  },
};
await mkdir(WEB_EVIDENCE_DIR, { recursive: true });
// Tarayıcıyı aç, senaryoya uygun görünümleri seç ve başarısız koşuda iz dosyalarını sakla.
const browser = await chromium.launch({ channel: PLAYWRIGHT_CHANNEL });
let passed = false;
try {
  console.log(`${testId} | Playwright ${require("playwright/package.json").version} | Chromium ${browser.version()}`);
  const selected = testId === "WEB-05[16x9]" || testId === "S-03[playwright-failure]" ? [screens[0]] :
    testId === "WEB-05[9x16]" ? [screens[1]] : screens;
  const displays = await Promise.all(selected.map((screen) => openScreen(browser, screen)));
  await cases[testId](displays);
  passed = true;
} finally {
  try {
    const traces = await Promise.allSettled([...contexts].map(([aspect, context]) => context.tracing.stop(
      passed ? {} : { path: join(WEB_EVIDENCE_DIR, `trace-${aspect}.zip`) },
    )));
    for (const trace of traces) {
      if (trace.status === "rejected") console.error("Playwright trace:", trace.reason);
    }
  } finally {
    await browser.close();
  }
}
