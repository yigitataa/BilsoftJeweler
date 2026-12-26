import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { signIn } from "./panel_sign_in.mjs";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: web, WEB_API_URL: api, PLAYWRIGHT_CHANNEL, PANEL_FIXTURE_TOKEN: token,
  PANEL_FIXTURE_WRONG_AUD: wrongAudience } = process.env;

const branchesPath = "/api/v1/admin/branches";
const sessionPath = "/api/panel/session";
const webRule = (id) => `/api/panel/branches/${id}/price-rule`;
const adminRule = (id) => `${branchesPath}/${id}/price-rule`;
const publicPath = (slug) => `/api/v1/public/stores/${slug}/prices`;
const requestOptions = (data) => ({ data, headers: { Origin: web } });
const authorization = (credential) => ({ Authorization: `Bearer ${credential}` });
const draft = (page) => page.getByRole("textbox", { name: "Yeni makas (%)" });
const version = (page, value) => shown(page.getByTestId("rule-version"), value);
const spread = (page, value) => shown(page.getByTestId("current-spread"), value);

async function shown(locator, value) {
  await locator.getByText(value, { exact: true }).waitFor();
}

async function code(response, expected, label) {
  assert.equal(response.status(), expected, label);
  console.log(`${label} = HTTP ${response.status()}`);
}

async function publicPrice(context, slug) {
  const response = await context.request.get(api + publicPath(slug));
  assert.equal(response.status(), 200);
  const { serverTime, prices } = await response.json();
  assert.ok(serverTime);
  return prices[0];
}

async function signInAs(page, label, options) {
  await signIn(page, web, label);
  await page.getByRole("combobox", { name: "Şube" }).waitFor();
  const actual = await page.getByRole("combobox", { name: "Şube" }).locator("option").allTextContents();
  assert.deepEqual(actual, options);
  console.log(`${label} şubeleri = ${actual.join(", ")}`);
}

async function write(page, value, label = "Makası kaydet") {
  await draft(page).fill(value);
  await page.getByRole("button", { name: label, exact: true }).click();
}

async function rejectRate(page, publicationStatus) {
  await signInAs(page, "A · Makas yöneticisi", ["demo", "demo-a-ek"]);
  await page.getByRole("combobox", { name: "Şube" }).selectOption("3");
  await spread(page, "%3");
  await shown(page.getByTestId("panel-price-status"), publicationStatus);
  const missing = page.getByRole("alert").filter({ hasText: "Fiyat alınamayan kalemler" });
  await missing.waitFor();
  await page.keyboard.press("Escape");
  await missing.waitFor({ state: "hidden" });
  assert.equal(await page.getByText(/Fiyat alınamayan kalemler/).count(), 0);
  const noRate = page.waitForResponse((response) => response.url().endsWith(webRule(3)) && response.request().method() === "PUT");
  await write(page, "7");
  await code(await noRate, 422, "Taze kur yok");
  const warning = page.getByRole("alert").filter({ hasText: /Taze kur yok/ });
  await warning.waitFor();
  const evidence = process.env.WEB_EVIDENCE_DIR;
  await mkdir(evidence, { recursive: true });
  if (publicationStatus === "UNAVAILABLE") await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(evidence, "uyari.png"), animations: "disabled" });
  const box = await warning.boundingBox();
  assert.ok(box && box.y >= 0 && box.y < 100 && box.x + box.width <= page.viewportSize().width);
  const checkPrice = page.getByRole("button", { name: "Satış kurunu kontrol et" });
  const reload = page.waitForResponse(response => response.url().endsWith("/branches/3/market-prices") && response.ok());
  await checkPrice.click();
  await reload;
  await warning.waitFor({ state: "hidden" });
  assert.equal(await draft(page).inputValue(), "7");
  assert.equal(await page.evaluate(() => document.activeElement.id), "quote-title");
  console.log("Kur yeniden okundu. Has Gram Altın bölümüne gidildi. Taslak %7 korundu.");
  const repeat = page.waitForResponse(response => response.url().endsWith(webRule(3)) && response.request().method() === "PUT");
  await write(page, "7");
  await code(await repeat, 422, "İkinci denemede aynı kur uyarısı");
  await warning.waitFor();
  if (publicationStatus === "CHECKING") await page.keyboard.press("Escape");
  else await page.getByRole("button", { name: "Uyarıyı kapat" }).click();
  await warning.waitFor({ state: "hidden" });
  console.log("Uyarı kapatıldı", page.viewportSize(), publicationStatus === "CHECKING" ? "Escape" : "çarpı");
  assert.equal(await draft(page).inputValue(), "7");
  await version(page, "1");
  console.log(`Şube yayını ${publicationStatus}. Makas %3/v1 ve taslak %7 korundu.`);
}

const cases = {
  "P03-SESSION": async (page, context) => {
    for (const path of ["/panel", "/panel/satis", "/panel/stok", "/panel/kasa", "/panel/cari", "/panel/altin", "/panel/fiyatlar"]) {
      await page.goto(web + path);
      await page.getByRole("link", { name: "Giriş yap" }).waitFor();
      assert.equal(await page.getByRole("navigation", { name: "Panel gezinmesi" }).count(), 0);
      assert.equal(await page.locator('input[type="password"]').count(), 0);
      assert.equal(await page.getByTestId("current-spread").count(), 0);
    }
    await code(await context.request.post(web + "/api/panel/login", {
      headers: { Origin: web }, form: { email: "test@example.invalid", password: "sentetik" },
    }), 404, "Demo modu kapalıyken doğrudan giriş POST");
    await code(await context.request.get(web + sessionPath), 401, "Oturumsuz panel oturumu");
    await code(await context.request.get(web + webRule(1)), 401, "Oturumsuz panel GET");
    await code(await context.request.get(web + "/api/panel/branches/1/accounts"), 401, "Oturumsuz cari geçidi");
    await code(await context.request.get(web + "/api/panel/branches/1/gold"), 401, "Oturumsuz altın geçidi");
    await code(await context.request.put(web + webRule(1), requestOptions({ spread: 0.05, expectedVersion: 1 })),
      401, "Oturumsuz panel PUT");
    await code(await context.request.get(api + branchesPath), 401, "Oturumsuz API liste");
    await code(await context.request.get(api + branchesPath, { headers: authorization(wrongAudience) }),
      401, "Yanlış JWT hedef kitlesi");
    await page.goto(web + "/api/panel/callback?code=invalid&state=invalid");
    await page.getByRole("alert").getByText(/Giriş doğrulanamadı/).waitFor();

    await signInAs(page, "A · Makas yöneticisi", ["demo", "demo-a-ek"]);
    await version(page, "1");
    assert.equal(new URL(page.url()).pathname, "/panel/fiyatlar");
    const cookies = await context.cookies(web + sessionPath);
    assert.ok(cookies.some((cookie) => cookie.name.endsWith("session-0") && cookie.httpOnly && cookie.sameSite === "Lax"));
    assert.doesNotMatch(await page.evaluate(() => document.cookie), /bilsoft-panel/);
    const otherTab = await context.newPage();
    await otherTab.goto(web + "/panel/fiyatlar");
    await version(otherTab, "1");
    await code(await context.request.post(web + "/api/panel/logout", { headers: { Origin: "https://example.invalid" } }),
      403, "Başka origin üzerinden çıkış");
    await page.getByRole("button", { name: "Çıkış yap" }).click();
    for (const tab of [page, otherTab]) await tab.getByRole("link", { name: "Giriş yap" }).waitFor();
    await code(await context.request.get(web + sessionPath), 401, "Çıkış sonrası oturum");
    assert.ok((await context.cookies(web + sessionPath)).every((cookie) => !cookie.name.endsWith("session-0")));
    console.log("Yedi panel yolu giriş ekranında açıldı. Geçersiz geri dönüş reddedildi. Giriş geri dönüşü, HttpOnly ve iki sekmede çıkış doğrulandı.");
  },

  "P03-BRANCHES": async (page, context, browser) => {
    await signInAs(page, "A · Makas yöneticisi", ["demo", "demo-a-ek"]);
    const response = await context.request.get(web + sessionPath);
    assert.deepEqual((await response.json()).branches, [
      { id: "1", slug: "demo", canManagePriceRule: true },
      { id: "3", slug: "demo-a-ek", canManagePriceRule: true },
    ]);
    await spread(page, "%1");
    await shown(page.getByTestId("panel-price-amount"), "5.050,00");
    await draft(page).fill("9");
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route(web + webRule(3), async (route) => {
      entered.resolve();
      await release.promise;
      await route.continue().catch(() => {});
    }, { times: 1 });
    const chooser = page.getByRole("combobox", { name: "Şube" });
    await chooser.selectOption("3");
    await entered.promise;
    assert.equal(await page.getByTestId("current-spread").count(), 0);
    assert.equal(await draft(page).count(), 0);
    assert.doesNotMatch(await page.getByTestId("panel-price-amount").innerText(), /5\.050/);
    await chooser.selectOption("1");
    await spread(page, "%1");
    release.resolve();
    await chooser.selectOption("3");
    await spread(page, "%3");
    assert.equal(await draft(page).inputValue(), "3");
    assert.equal(await page.getByTestId("panel-price-amount").innerText(), "—");

    await page.goto(web + "/panel/fiyatlar?branchId=2&branch=demo-b");
    await spread(page, "%3");
    assert.equal(await chooser.inputValue(), "3");
    await chooser.evaluate((select) => select.add(new Option("Yabancı şube", "2")));
    await chooser.selectOption("2");
    await spread(page, "%3");
    assert.equal(await chooser.inputValue(), "3");
    for (const [base, path, opts] of [[web, webRule(2), {}], [api, adminRule(2), { headers: authorization(token) }]]) {
      await code(await context.request.get(base + path, opts), 404, "A → B özel GET");
      await code(await context.request.put(base + path, {
        ...opts, data: { branchId: 1, canManagePriceRule: true, expectedVersion: 1, spread: 0.08 },
        headers: { Origin: web, ...opts.headers },
      }), 404, "A → B değişmiş gövdeli PUT");
    }
    await code(await context.request.put(web + webRule(1), {
      data: { expectedVersion: 1, spread: 0.08 }, headers: { Origin: "https://example.invalid" },
    }), 403, "Başka origin üzerinden makas yazımı");

    const another = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const other = await another.newPage();
      await signInAs(other, "B · Makas yöneticisi", ["demo-b"]);
      await spread(other, "%2");
      await code(await another.request.get(web + webRule(1)), 404, "B → A özel GET");
      const noMembership = await browser.newContext({ ignoreHTTPSErrors: true });
      try {
        const empty = await noMembership.newPage();
        await signIn(empty, web, "Şube üyeliği olmayan hesap");
        await empty.getByText("Bu hesaba bağlı şube bulunamadı.").waitFor();
        assert.deepEqual((await (await noMembership.request.get(web + sessionPath)).json()).branches, []);
      } finally {
        await noMembership.close();
      }
    } finally {
      await another.close();
    }
    console.log("Eski fiyat, kural ve taslak şube geçişinde temizlendi. A ek şubesi %3 ve yayınsız. Değişmiş URL, gövde ve origin ile yetki aşılmadı.");
  },

  "P03-READ": async (page, context) => {
    await signInAs(page, "A · Salt okuma", ["demo"]);
    await version(page, "1");
    await spread(page, "%1");
    assert.equal(await draft(page).count(), 0);
    await page.getByText(/makas kuralını görüntüleyebilirsiniz/).waitFor();
    await code(await context.request.put(web + webRule(1),
      requestOptions({ expectedVersion: 1, spread: 0.05, canManagePriceRule: true })), 404, "Salt okuma kullanıcısı PUT");
    assert.deepEqual(await (await context.request.get(web + webRule(1))).json(), { ruleVersion: "1", spread: "0.01" });
    await page.goto(web + "/panel/kullanicilar");
    await page.getByText("Bu ekran İşletme Yöneticisi rolüyle açılır.").waitFor();
    assert.equal(await page.getByRole("link", { name: "Kullanıcılar", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: /Yönetici yap|Erişimi kaldır/ }).count(), 0);
    console.log("Kullanıcı yönetimi bağlantısı ve işlemleri salt okuma oturumunda görünmedi.");
    console.log("Salt okuma %1/v1 gördü. Düzenleyici yok, elle gönderilen yazımdan sonra kural %1/v1 kaldı.");
  },

  "P03-PUBLISH": async (page, context) => {
    await signInAs(page, "A · Makas yöneticisi", ["demo", "demo-a-ek"]);
    const displays = [];
    for (const [slug, price] of [["demo", "5050.00"], ["demo-b", "6120.00"]]) {
      for (const route of ["tv", "vitrin"]) {
        const display = await context.newPage();
        await display.goto(`${web}/${route}/${slug}`);
        await display.getByText(price, { exact: true }).waitFor();
        displays.push(display);
      }
    }
    const beforeA = await publicPrice(context, "demo");
    const beforeB = await publicPrice(context, "demo-b");
    const beforeExtra = await publicPrice(context, "demo-a-ek");
    await version(page, "1");
    const reply = page.waitForResponse((response) => response.url().endsWith(webRule(1)) && response.request().method() === "PUT");
    await write(page, "2,5");
    const result = await reply;
    await code(result, 200, "Yetkili makas kaydı");
    assert.deepEqual(result.request().postDataJSON(), { expectedVersion: 1, spread: 0.025 });
    await version(page, "2");
    await spread(page, "%2,5");
    await shown(page.getByTestId("panel-price-amount"), "5.125,00");
    await page.getByText("Makas kaydedildi. Kural sürümü 2.").waitFor();
    const published = await publicPrice(context, "demo");
    assert.deepEqual([published.amount, published.publicationVersion, published.observedAt],
      ["5125.00", 2, beforeA.observedAt]);
    assert.deepEqual(await (await context.request.get(web + publicPath("demo"))).json().then(({ prices }) => prices[0]), published);
    assert.deepEqual(await publicPrice(context, "demo-b"), beforeB);
    assert.deepEqual(await publicPrice(context, "demo-a-ek"), beforeExtra);
    for (const display of displays.slice(0, 2)) {
      await display.getByTestId("price-amount").getByText("5.125,00", { exact: true }).waitFor({ timeout: 10_000 });
      assert.equal(await display.getByTestId("price-amount").getAttribute("data-version"), "2");
    }
    for (const display of displays.slice(2)) {
      await shown(display.getByTestId("price-amount"), "6.120,00");
      assert.equal(await display.getByTestId("price-amount").getAttribute("data-version"), "1");
    }
    console.log("A kuralı %2,5/v2 ve panel/API/TV/vitrin 5125.00/v2. Kaynak gözlemi aynı. B API/TV/vitrin 6120.00/v1; ek şube yayınsız kaldı.");
  },

  "P03-CONFLICT": async (page, context) => {
    await signInAs(page, "A · Makas yöneticisi", ["demo", "demo-a-ek"]);
    const other = await context.newPage();
    await other.goto(web + "/panel/fiyatlar");
    await version(page, "1");
    await version(other, "1");
    await draft(other).fill("4");
    await write(page, "2");
    await version(page, "2");
    const conflict = other.waitForResponse((response) => response.url().endsWith(webRule(1)) && response.request().method() === "PUT");
    await other.getByRole("button", { name: "Makası kaydet" }).click();
    await code(await conflict, 409, "Eski expectedVersion");
    await other.getByRole("alert").getByText(/Girdiğiniz makas korundu/).waitFor();
    assert.equal(await draft(other).inputValue(), "4");
    assert.equal(await other.getByRole("button", { name: "Makası kaydet", exact: true }).count(), 0);
    await other.getByRole("button", { name: "Güncel kuralı yükle" }).click();
    await version(other, "2");
    await spread(other, "%2");
    assert.equal(await draft(other).inputValue(), "4");
    await other.getByText(/yeniden onaylayın/).waitFor();
    await other.getByRole("button", { name: "Onayla ve kaydet" }).click();
    await version(other, "3");
    await spread(other, "%4");
    console.log("Eski v1 HTTP 409. %4 korunup güncel %2/v2 gösterildi. Yeniden onay %4/v3 yazdı.");
  },

  "P03-RATE[missing]": (page) => rejectRate(page, "UNAVAILABLE"),
  "P03-RATE[stale]": (page) => rejectRate(page, "CHECKING"),

  "P03-RATE[connection]": async (page) => {
    await signInAs(page, "A · Makas yöneticisi", ["demo", "demo-a-ek"]);
    await spread(page, "%1");
    await page.route(web + webRule(1), (route) => route.abort("failed"), { times: 1 });
    await write(page, "7");
    await page.getByRole("alert").getByText(/hizmetine ulaşılamadı/).waitFor();
    assert.equal(await draft(page).inputValue(), "7");
    await version(page, "1");
    assert.equal(await page.getByText(/Taze kur yok/).count(), 0);
    console.log("Tarayıcı bağlantı hatası ayrı metinle gösterildi, taslak %7 ve kural %1/v1 kaldı.");
  },

  "P03-EXPIRY": async (page, context) => {
    await signInAs(page, "A · Kısa oturum", ["demo"]);
    await version(page, "1");
    const credential = (await context.cookies(web + sessionPath)).find((cookie) => cookie.name.endsWith("session-0")).value;
    await code(await context.request.get(api + branchesPath, { headers: authorization(credential) }), 200, "Süresi dolmadan JWT");
    await page.getByRole("link", { name: "Yeniden giriş yap" }).waitFor({ timeout: 12_000 });
    await page.getByRole("alert").getByText(/Oturumunuz sona erdi/).waitFor();
    assert.equal(await page.getByTestId("current-spread").count(), 0);
    await code(await context.request.get(web + sessionPath), 401, "Süre sonrası panel oturumu");
    // Browser timer deliberately accounts for transport time and can expire just before the JWT.
    const expiration = JSON.parse(Buffer.from(credential.split(".")[1], "base64url")).exp * 1_000;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, expiration - Date.now() + 100)));
    await code(await context.request.get(api + branchesPath, { headers: authorization(credential) }), 401, "Süresi dolan JWT");
    await page.getByRole("link", { name: "Yeniden giriş yap" }).click();
    await page.getByRole("button", { name: "A · Makas yöneticisi", exact: true }).click();
    await version(page, "1");
    assert.equal(new URL(page.url()).pathname, "/panel/fiyatlar");
    console.log("Kısa oturum özel veriyi kaldırdı. Aynı rota yeni kimlik doğrulamasıyla geri açıldı.");
  },

  "P03-PRODUCTION": async (page, context) => {
    await code(await context.request.get(api + branchesPath, { headers: authorization(token) }), 401, "Üretim API sentetik JWT");
    await code(await context.request.get(api + adminRule(1), { headers: { "X-Test-Subject": "fixture-a" } }),
      401, "Üretim API eski fixture başlığı");
    await signIn(page, web);
    await page.getByRole("alert").getByText(/Giriş doğrulanamadı/).waitFor();
    await code(await context.request.get(web + sessionPath), 401, "Üretim paneli oturum oluşturmadı");
    assert.equal(await page.getByTestId("current-spread").count(), 0);
    assert.ok((await context.cookies(web + sessionPath)).every((cookie) => !cookie.name.endsWith("session-0")));
    console.log("Production Kestrel sentetik kimliği reddetti. Next.js oturum çerezi üretmedi.");
  },
};

const [testId] = process.argv.slice(2);
const browser = await chromium.launch(PLAYWRIGHT_CHANNEL ? { channel: PLAYWRIGHT_CHANNEL } : {});
console.log(`${testId} | Playwright ${require("playwright/package.json").version} | Chromium ${browser.version()}`);
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await cases[testId](page, context, browser);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
