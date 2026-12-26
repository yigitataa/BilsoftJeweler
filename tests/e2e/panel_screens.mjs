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
const [, width, height] = /^PANEL-PRICES\[(\d+)x(\d+)\]$/.exec(testId);
const viewport = { width: Number(width), height: Number(height) };
const { WEB_BASE_URL, WEB_API_URL, WEB_PRICE_API_DLL, WEB_EVIDENCE_DIR, PLAYWRIGHT_CHANNEL } = process.env;
const pricePath = "/api/v1/public/stores/demo/prices";
const marketPath = "/api/panel/branches/1/market-prices";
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

async function readPrice(url) {
  const response = await fetch(url + pricePath);
  assert.equal(response.status, 200);
  return (await response.json()).prices[0];
}

async function prices(page) {
  const panelEndpoint = WEB_BASE_URL + marketPath;
  const release = Promise.withResolvers();
  const intercepted = Promise.withResolvers();
  await page.route(panelEndpoint, async (route) => {
    intercepted.resolve();
    await release.promise;
    await route.continue();
  }, { times: 1 });
  let drop = true;
  let dropped = 0;
  let checks = 0;
  let reads = 0;
  page.on("request", request => { if (request.url() === panelEndpoint) reads++; });
  await page.routeWebSocket("**/hubs/prices", socket => {
    const server = socket.connectToServer();
    server.onMessage(data => {
      if (String(data).includes('"Prices"') && drop) {
        dropped++;
        return;
      }
      if (String(data).includes('"MarketVersion"')) {
        if (drop && dropped) checks++;
        if (!drop) return;
      }
      socket.send(data);
    });
  });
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
  await page.getByTestId("stream-mode").getByText("SignalR + REST", {exact:true}).waitFor({timeout:6000});
  await page.waitForFunction(() => document.querySelector('[data-testid="stream-check"]').textContent.trim() !== "—");
  const baseline = reads;
  const firstVersion = Number((await page.getByTestId("stream-version").innerText()).slice(1));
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
  const elapsed = Date.now() - Date.parse(observedAt) - 77000;
  assert.equal(dropped, 1);
  assert(checks >= 1 && elapsed < 4000);
  assert.equal(reads, baseline + 1);
  assert.equal(await page.getByTestId("stream-recovered").innerText(), "1");
  assert.equal(await page.getByTestId("stream-version").innerText(), "v" + (firstVersion + 1));
  console.log("Kayıp yayın telafisi", elapsed, "ms. Tek ek özel GET, şube sürümü", firstVersion + 1, "oldu.");
  drop = false;
  const api = await readPrice(WEB_API_URL);
  assert.deepEqual(await readPrice(WEB_BASE_URL), api);
  assert.deepEqual([api.status, api.amount, api.publicationVersion], ["FRESH", "5050.00", 1]);
  assert.equal(Date.parse(api.observedAt), Date.parse(observedAt));
  assert.equal(await observed.locator("time").getAttribute("datetime"), api.observedAt);
  assert.match(await observed.innerText(), /TSİ$/);
  assert.equal(await amount.innerText(), "5.050,00");
  assert.equal(await version.innerText(), "1");
  await capture(page, "fresh", amount, status, observed, version);
  await page.getByTestId("stream-mode").getByText("REST · 5 sn",{exact:true}).waitFor({timeout:6500});
  console.log("Kontrol mesajları durdu. REST 5 sn etkin.");
  await status.getByText("CHECKING", { exact: true }).waitFor({ timeout: 16_000 });
  assert.equal(await amount.innerText(), "5.050,00");
  assert.equal(await version.innerText(), "1");
  assert.equal(await observed.locator("time").getAttribute("datetime"), api.observedAt);
  await capture(page, "stale", amount, status, observed, version);

  await page.routeWebSocket("**/hubs/prices", socket => socket.close());
  await page.route(panelEndpoint, (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.reload();
  await page.getByText("Şube fiyatlarına ulaşılamadı. Yeniden denenecek.").waitFor();
  assert.equal(await status.innerText(), "UNAVAILABLE");
  assert.deepEqual([await amount.innerText(), await version.innerText(), await observed.innerText()], ["—", "—", "—"]);
  await capture(page, "http-503", amount, status, observed, version);
  console.log(`Yükleniyor → UNAVAILABLE → FRESH 5.050,00 TL / v1 / ${api.observedAt} → aynı yayın CHECKING. ` +
    "İlk 503 sonrasında UNAVAILABLE, boş alanlar ve bağlantı açıklaması.");
}

await mkdir(WEB_EVIDENCE_DIR, { recursive: true });
const browser = await chromium.launch(PLAYWRIGHT_CHANNEL ? { channel: PLAYWRIGHT_CHANNEL } : {});
console.log(`${testId} | Playwright ${require("playwright/package.json").version} | Chromium ${browser.version()}`);
try {
  const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  await signIn(page, WEB_BASE_URL, "A · Makas yöneticisi", "/panel");
  await page.getByRole("heading", { name: "Son işlemler", exact: true }).waitFor();
  const forbidden = [];
  const pageErrors = [];
  context.on("request", (request) => {
    const url = new URL(request.url());
    const session = url.pathname === "/api/panel/session";
    const priceRead = [marketPath, "/api/panel/branches/1/price-rule"].includes(url.pathname);
    if (request.method() !== "GET" || (url.pathname.startsWith("/api/") && !session && !priceRead)) {
      forbidden.push(`${request.method()} ${url.pathname}`);
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    await prices(page);
    assert.deepEqual(forbidden, []);
    assert.deepEqual(pageErrors, []);
    console.log("Fiyat ekranında yalnız oturum ve fiyat okumaları gönderildi.");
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
