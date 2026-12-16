import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: web, WEB_EVIDENCE_DIR: evidence, PANEL_DEMO_EMAIL: email, PANEL_DEMO_PASSWORD: password } = process.env;
const [test] = process.argv.slice(2);
const [, width, height] = /\[(\d+)x(\d+)\]$/.exec(test);
assert.ok(email && password, "Demo giriş fixture'ı başlatılmalıdır.");
await mkdir(evidence, { recursive: true });

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
try {
  const mobile = Number(width) < 600;
  const page = await browser.newPage({
    viewport: { width: Number(width), height: Number(height) },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: "no-preference",
  });
  page.setDefaultTimeout(8_000);
  const errors = [];
  const origins = new Set();
  page.on("pageerror", error => errors.push(error.message));
  page.on("framenavigated", frame => {
    if (frame === page.mainFrame()) origins.add(new URL(frame.url()).origin);
  });
  console.log(`${test} | Chromium ${browser.version()} | Playwright ${require("playwright/package.json").version}`);

  const returnTo = "/panel/raporlar?sube=1";
  const open = await page.goto(web + returnTo);
  assert.equal(open.status(), 200);
  const login = page.getByRole("button", { name: "Giriş yap", exact: true });
  await login.waitFor();
  const loginPath = `/api/panel/login?returnTo=${encodeURIComponent(returnTo)}`;
  assert.equal(await page.locator("main form").getAttribute("action"), loginPath);
  assert.equal(await page.getByRole("heading", { name: "Tezgâh paneli", exact: true }).count(), 1);
  assert.equal(await page.locator("main select, main [role=radiogroup]").count(), 0);
  assert.equal(await page.locator("main input").count(), 2);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), Number(width));
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), Number(height));
  const loginBox = await login.boundingBox();
  assert.ok(loginBox.y + loginBox.height <= Number(height));

  assert.equal(await page.getByRole("button", { name: /animasyonu/i }).count(), 0);
  const canvas = page.locator("canvas");
  const frame = () => canvas.evaluate(node => node.toDataURL());
  const moving = await frame();
  await page.waitForFunction(previous => document.querySelector("canvas").toDataURL() !== previous, moving);
  await page.screenshot({ path: join(evidence, "giris.png") });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const reduced = await frame();
  await page.waitForTimeout(250);
  assert.equal(await frame(), reduced);
  console.log("Rol alanı ve animasyon düğmesi yok. Giriş ilk ekranda. Altın animasyonu çalıştı ve azaltılmış hareket tercihinde sabit kaldı.");

  const foreign = await page.request.post(web + loginPath, {
    headers: { Origin: "http://127.0.0.1:1" },
    form: { email, password: "Gecersiz-sentetik-parola" },
    maxRedirects: 0,
  });
  assert.equal(foreign.status(), 403);
  const emailField = page.getByLabel("E-posta");
  const passwordField = page.getByLabel("Parola");
  await emailField.fill(email);
  await passwordField.fill("Gecersiz-sentetik-parola");
  await login.click();
  await page.getByRole("alert").getByText("E-posta veya parola geçersiz.").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("oturum"), "parola");
  assert.equal((await page.request.get(web + "/api/panel/session")).status(), 401);

  await emailField.fill(email);
  await passwordField.fill(password);
  const callback = page.waitForRequest(request => new URL(request.url()).pathname === "/api/panel/callback");
  await login.click();
  await callback;
  await page.waitForURL(web + returnTo);
  assert.deepEqual([...origins], [new URL(web).origin]);
  const response = await page.request.get(web + "/api/panel/session");
  assert.equal(response.status(), 200);
  const session = await response.json();
  assert.deepEqual(session.branches.map(branch => branch.slug), ["demo", "demo-a-ek"]);
  assert.equal(session.manageableBusinesses.length, 1);
  const menu = page.getByRole("button", { name: "Menü", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "Kullanıcılar" }).click();
  const admin = page.getByRole("row").filter({ hasText: email });
  await admin.getByText("İşletme Yöneticisi", { exact: true }).waitFor();
  assert.equal(errors.length, 0, errors.join("\n"));
  console.log("Başka origin 403. Yanlış parola aynı kartta uyarı verdi ve oturum 401 kaldı. Doğru parola tek gönderimde OIDC geri dönüşüyle raporu açtı; oturum 200, ikinci ekran yok, PostgreSQL yönetici kaydı görünür.");
  await page.screenshot({ path: join(evidence, "yonetici.png") });
} finally {
  await browser.close();
}
