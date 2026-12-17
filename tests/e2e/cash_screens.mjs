import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { signIn } from "./panel_sign_in.mjs";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: base, WEB_EVIDENCE_DIR: evidence, PLAYWRIGHT_CHANNEL: channel } = process.env;
const [testId] = process.argv.slice(2);
const viewport = testId.endsWith("[1920x1080]") ? { width: 1920, height: 1080 } : { width: 1366, height: 768 };
const path = "/panel/kasa";
const cash = "/api/panel/branches/1/cash";

await mkdir(evidence, { recursive: true });
const browser = await chromium.launch(channel ? { channel } : {});
try {
  const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const cashTable = page.getByRole("table", { name: "Kasa hareketleri" });
  const metrics = page.getByRole("region", { name: "Kasa mutabakatı" });
  const openForm = page.getByRole("form", { name: "Kasa açılışı" });
  const moveForm = page.getByRole("form", { name: "Kasa hareketi" });
  const closeForm = page.getByRole("form", { name: "Kasa kapanışı" });
  const countField = page.getByLabel("Sayılan nakit (TL)", { exact: true });
  const error = [];
  page.on("pageerror", (issue) => error.push(issue.message));
  console.log(`${testId} · Chrome ${browser.version()} · Playwright ${require("playwright/package.json").version}`);

  async function values(expected) {
    await metrics.getByText(expected[0], { exact: true }).first().waitFor();
    assert.deepEqual(await metrics.locator("dd").allTextContents(), expected);
  }

  async function readDay() {
    const response = await context.request.get(base + cash);
    assert.equal(response.status(), 200);
    return (await response.json()).day;
  }

  async function open(amount) {
    await openForm.getByLabel("Açılış bakiyesi (TL)").fill(amount);
    const pending = page.waitForResponse((response) => response.url().endsWith(cash + "/open") && response.request().method() === "POST");
    await openForm.getByRole("button", { name: "Kasayı aç" }).click();
    const response = await pending;
    assert.equal(response.status(), 201);
    await page.getByText("Kasa açıldı.", { exact: true }).waitFor();
    return readDay();
  }

  async function move(kind, amount, reason, reference) {
    await moveForm.getByLabel("Hareket türü").selectOption(kind);
    await moveForm.getByLabel("Tutar (TL)").fill(amount);
    await moveForm.getByLabel("Gerekçe").fill(reason);
    await moveForm.getByLabel("İşlem referansı (isteğe bağlı)").fill(reference);
    const pending = page.waitForResponse((response) => response.url().endsWith("/movements") && response.request().method() === "POST");
    await moveForm.getByRole("button", { name: "Hareketi kaydet" }).click();
    const response = await pending;
    assert.equal(response.status(), 201);
    await cashTable.getByText(reference, { exact: true }).waitFor();
    const item = (await readDay()).movements.find((entry) => entry.reference === reference);
    assert.deepEqual([item.kind, item.reason, item.reference, item.actorSubject, item.branchId],
      [kind, reason, reference, "fixture-cashier", 1]);
    assert.ok(item.businessDate && item.dayId && item.occurredAt);
  }

  const closeButton = closeForm.getByRole("button", { name: "Günü kapat" });

  async function close(amount, status) {
    await countField.fill(amount);
    const pending = page.waitForResponse((response) => response.url().endsWith("/close") && response.request().method() === "POST");
    await closeButton.press("Enter");
    const response = await pending;
    assert.equal(response.status(), status);
    console.log(`Kapanış ${amount} HTTP ${status}`);
    return readDay();
  }

  const post = (url, data) => context.request.post(base + url, { data, headers: { Origin: base } });

  if (testId === "C05-UI[overnight]") {
    await signIn(page, base, "A · Şube yöneticisi", path);
    const notice = page.getByText(/tarihli kasa hâlâ açık/);
    await notice.waitFor();
    const status = (await (await context.request.get(base + cash)).json());
    const staleDay = status.day.businessDate;
    assert.notEqual(staleDay, status.businessDate);
    assert.match(await notice.innerText(), new RegExp(staleDay.split("-").reverse().join("\\.")));
    assert.equal(await openForm.count(), 0);
    assert.equal(await moveForm.count(), 0);
    await page.screenshot({ path: join(evidence, "previous-day.png") });
    await close("2000,00", 200);
    await openForm.waitFor();
    const today = await open("250,00");
    assert.equal(today.businessDate, status.businessDate);
    await values(["250,00 TL", "0,00 TL", "—", "—"]);
    console.log(`Önceki ${staleDay} açık gösterildi, kapatıldı. ${today.businessDate} açıldı.`);
  } else {
    await signIn(page, base, "A · Kasiyer", path);
    await openForm.waitFor();
    assert.equal(await page.getByRole("navigation").locator('[aria-current="page"]').innerText(), "Kasa");
    await openForm.getByLabel("Açılış bakiyesi (TL)").fill("-1");
    await openForm.getByRole("button", { name: "Kasayı aç" }).click();
    await page.getByRole("alert").getByText(/Açılış tutarı sıfır/).waitFor();
    const day = await open("2000,00");
    await cashTable.getByText("Henüz hareket yok.").waitFor();
    await values(["2.000,00 TL", "0,00 TL", "—", "—"]);
    await move("cash_in", "500,00", "Kasa takviyesi", "DEMO-IN");
    await move("expense", "150,00", "Ofis gideri", "DEMO-EXP");
    await move("card_in", "300,00", "POS tahsilatı", "DEMO-POS");
    await values(["2.350,00 TL", "300,00 TL", "—", "—"]);
    const figures = await metrics.locator("dd").evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().y)));
    assert.equal(new Set(figures).size, 1, "Dört toplam aynı satırda");
    assert.equal(await closeForm.count(), 0);
    assert.equal((await post(`${cash}/${day.id}/close`, { countedCash: "2350.00" })).status(), 403);

    await page.getByRole("button", { name: "Çıkış yap" }).click();
    await signIn(page, base, "A · Şube yöneticisi", path);
    await countField.fill("2340,00");
    await values(["2.350,00 TL", "300,00 TL", "2.340,00 TL", "−10,00 TL"]);
    const mismatch = await close("2340,00", 409);
    assert.equal(mismatch.closedAt, null);
    const dialog = page.getByRole("dialog", { name: "Kasa sayım farkı" });
    await dialog.waitFor();
    assert.deepEqual(await dialog.locator("dd").allTextContents(), ["2.350,00 TL", "2.340,00 TL", "−10,00 TL"]);
    await page.screenshot({ path: join(evidence, "count-mismatch.png") });
    await dialog.getByRole("button", { name: "Vazgeç" }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal((await readDay()).closedAt, null);
    assert.equal(await closeButton.evaluate(button => button === document.activeElement), true, "Vazgeç odağı Günü kapat düğmesine döndürür");
    await close("2340,00", 409);
    await dialog.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal((await readDay()).closedAt, null);
    assert.equal(await closeButton.evaluate(button => button === document.activeElement), true, "Escape odağı Günü kapat düğmesine döndürür");
    console.log("Vazgeç ve Escape sonrası kasa açık kaldı ve odak Günü kapat düğmesine döndü.");
    await close("2340,00", 409);
    const accepted = page.waitForResponse((response) => response.url().endsWith("/close") && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "Farkı onayla ve kapat" }).click();
    assert.equal((await accepted).status(), 200);
    await dialog.waitFor({ state: "hidden" });
    const closed = await readDay();
    assert.equal(closed.closedBy, "fixture-cash-manager");
    await page.getByText("Kapalı", { exact: true }).waitFor();
    await values(["2.350,00 TL", "300,00 TL", "2.340,00 TL", "−10,00 TL"]);
    assert.equal(await moveForm.count(), 0);
    assert.equal((await post(`${cash}/${day.id}/movements`, {
      requestId: randomUUID(), kind: "cash_in", amount: "5.00", reason: "Kapalı kasa denemesi",
    })).status(), 409);
    await page.screenshot({ path: join(evidence, "cash-closed.png") });
    console.log("Kasa 2000 + 500 − 150 = 2350, ayrı POS 300. 2340 ilk istekte açık, vazgeçince açık, ikinci onayla kapalı. Fark −10 TL, sonraki hareket 409.");

    await page.getByRole("button", { name: "Çıkış yap" }).click();
    await signIn(page, base, "A · Salt okuma", path);
    await values(["2.350,00 TL", "300,00 TL", "2.340,00 TL", "−10,00 TL"]);
    await cashTable.getByText("DEMO-POS", { exact: true }).waitFor();
    assert.equal(await openForm.count(), 0);
    assert.equal(await closeForm.count(), 0);
    assert.equal((await post(`${cash}/${day.id}/movements`, {
      requestId: randomUUID(), kind: "cash_in", amount: "5.00", reason: "Salt okuma denemesi",
    })).status(), 403);

    await page.getByRole("button", { name: "Çıkış yap" }).click();
    await signIn(page, base, "B · Makas yöneticisi", path);
    await openForm.waitFor();
    assert.deepEqual(await page.getByRole("combobox", { name: "Şube", exact: true }).locator("option").allTextContents(), ["demo-b"]);
    assert.equal(await cashTable.count(), 0);
    await page.getByRole("button", { name: "Çıkış yap" }).click();
    await signIn(page, base, "A · Şube yöneticisi", path);
    await page.getByText("Kapalı", { exact: true }).waitFor();
    assert.equal(await openForm.count(), 0);
    await values(["2.350,00 TL", "300,00 TL", "2.340,00 TL", "−10,00 TL"]);
    console.log("Salt okuma gün ve hareketleri gördü. B şubesinde kayıt yoktu. A’ya dönünce aynı günün kapanışı korundu.");
  }
  assert.deepEqual(error, []);
} finally {
  await browser.close();
}
