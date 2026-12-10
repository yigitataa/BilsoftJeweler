import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(new URL("../../src/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const { WEB_BASE_URL: base, PILOT_OUTPUT: output, PILOT_CONTROL: control,
  PILOT_BILLING: profiles, PLAYWRIGHT_CHANNEL: channel } = process.env;
const browser = await chromium.launch({ channel: channel || undefined, headless: process.env.PLAYWRIGHT_HEADED !== "1" });
const a = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const b = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const displays = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const [terminalA, terminalB, tv, windowDisplay] = await Promise.all([a.newPage(), b.newPage(), displays.newPage(), displays.newPage()]);
const errors = [];
for (const page of [terminalA, terminalB, tv, windowDisplay]) page.on("pageerror", error => errors.push(error.message));
const id = () => crypto.randomUUID();
const pathFor = path => `${base}/api/panel/branches/1${path}`;
const button = (page, name) => page.getByRole("button", { name, exact: true });
const capture = (page, name) => page.screenshot({ path: join(output, `${name}.png`), fullPage: true });

async function panelRequest(terminal, path, data, expected = 200) {
  const login = data === undefined
    ? await terminal.request.get(pathFor(path))
    : await terminal.request.post(pathFor(path), { data, headers: { Origin: base } });
  const body = await login.json();
  if (expected !== null) assert.equal(login.status(), expected, `${path} HTTP ${login.status()} ${body?.status ?? ""}`);
  return expected === null ? [login.status(), body] : body;
}

async function signIn(page) {
  await page.goto(base + "/panel");
  await page.getByRole("link", { name: "Giriş yap" }).click();
  await button(page, "İşletme Yöneticisi").waitFor();
  assert.deepEqual(await page.locator('button[name="subject"]').allTextContents(), ["İşletme Yöneticisi"]);
  await button(page, "İşletme Yöneticisi").click();
  await page.getByRole("heading", { name: "Mağaza Özeti", exact: true }).waitFor();
  assert.equal(await page.getByLabel("Şube", { exact: true }).inputValue(), "1");
}

async function opening() {
  await terminalA.getByRole("link", { name: "Stok İşlemleri" }).click();
  await button(terminalA, "Açılış aktarımı").click();
  for (const [kind, file] of [["products", "opening-product.csv"], ["cash", "opening-cash.csv"], ["accounts", "opening-accounts.csv"]]) {
    await terminalA.locator(`input[name="${kind}"]`).setInputFiles(join("tests/pilot", file));
  }
  await button(terminalA, "Aktarımı önizle").click();
  await terminalA.getByRole("heading", { name: "Aktarım önizlemesi" }).waitFor();
  await terminalA.getByText("2.000,00 TL", { exact: true }).waitFor();
  assert.equal((await panelRequest(terminalB, "/cash")).day, null);
  await button(terminalA, "Açılışı onayla ve kaydet").click();
  await terminalA.getByText("Açılış aktarımı kaydedildi.", { exact: true }).waitFor();
  await capture(terminalA, "acilis");
  process.stdout.write("Terminal 1 CSV önizlemesi yazımsız, onayla 2.000 TL kasa ve iki birimli cari açılışlar.\n");
}

async function procure() {
  const [{ products }, { parties }] = await Promise.all([
    panelRequest(terminalA, "/inventory"), panelRequest(terminalA, "/accounts"),
  ]);
  const supplier = parties.find(party => party.kind === "supplier");
  const customer = parties.find(party => party.kind === "customer");
  const purchaseId = id();
  const root = `/accounts/purchase-documents/${purchaseId}`;
  const draft = await panelRequest(terminalA, "/accounts/purchase-documents", {
    id: purchaseId, revision: 0, supplierId: supplier.id, cashAmount: "0.00",
    lines: ["2.500", "3.000"].map(grams => ({
      productId: products[0].id, physicalGrams: grams, metalGrams: grams, cost: "800.00",
    })),
  }, 201);
  const approved = await panelRequest(terminalA, root + "/approve", { revision: draft.revision }, 201);
  const received = await panelRequest(terminalA, root + "/receive", { revision: approved.revision }, 201);
  return { supplier, customer, purchaseId, codes: received.lines.map(line => line.barcode) };
}

async function commerce() {
  await Promise.all([signIn(terminalA), signIn(terminalB)]);
  const sessions = await Promise.all([a.cookies(base + "/api/panel/session"), b.cookies(base + "/api/panel/session")]);
  const sessionName = sessions[0].find(cookie => cookie.name.includes("session"))?.name;
  assert.ok(sessionName && sessions[1].some(cookie => cookie.name === sessionName), "Both contexts must hold their own cookie store");
  await opening();
  const { supplier, customer, purchaseId, codes } = await procure();
  assert.deepEqual(codes, ["BK-D000001", "BK-D000002"]);
  const check = await panelRequest(terminalB, `/inventory/pieces/${codes[0]}`);
  assert.equal(check.available, true);
  const fullSale = barcode => ({ requestId: id(), barcode, expectedAmount: "1250.00" });
  const first = await panelRequest(terminalB, "/sales", {
    ...fullSale(codes[0]), customerId: customer.id, cashAmount: "0.00",
  }, 201);
  assert.equal((await panelRequest(terminalA, "/inventory")).pieces.filter(piece => piece.available).length, 1);

  const race = await Promise.all([terminalA, terminalB].map(terminal =>
    panelRequest(terminal, "/sales", fullSale(codes[1]), null)));
  assert.deepEqual(race.map(([status]) => status).sort(), [201, 409]);
  assert.equal(race.find(([status]) => status === 409)[1].status, "piece_unavailable");
  const winner = race.find(([status]) => status === 201)[1];
  const charged = (await panelRequest(terminalA, "/cash")).day;
  assert.equal(charged.expectedCash, "3250.00");
  assert.deepEqual(charged.movements.map(move => [move.reference, move.amount]), [[winner.id, "1250.00"]]);
  console.log(`Son tek parça ${codes[1]} · iki terminal HTTP ${race.map(([status]) => status).join("/")} · tek 1.250 TL tahsilat.`);

  const collected = await panelRequest(terminalB, `/accounts/sales/${first.id}/collections`, { requestId: id(), amount: "500.00" }, 201);
  await panelRequest(terminalA, "/payments/currency", {
    requestId: id(), direction: "buy", unit: "USD", quantity: "25", expectedRate: "34.00",
  }, 201);
  await panelRequest(terminalA, "/gold/receipts", {
    requestId: id(), weighing: { customerId: customer.id, physicalGrams: "2.750", metalGrams: "2.500", fineness: 750, agreedAmount: "100.00" },
    expectedUnitPrice: "800.00", settlement: "cash",
  }, 201);
  const returned = await panelRequest(terminalA, `/sales/${winner.id}/refund`, {}, 201);

  const { issuer, customer: profile } = JSON.parse(profiles);
  await panelRequest(terminalA, "/documents/settings", { receipt: { storeName: "Sentetik Pilot", paper: "80mm", fontSize: 11 }, issuer });
  await panelRequest(terminalA, `/documents/customers/${customer.id}`, profile);
  const docPath = `/documents/sales/${first.id}`;
  const document = await panelRequest(terminalA, docPath, { action: "draft", kind: "archive" }, 201);
  const waiting = await panelRequest(terminalA, docPath, { action: "send" });
  assert.equal(waiting.document.state, "uncertain");
  const sent = await panelRequest(terminalA, docPath, { action: "status" });
  assert.equal(sent.document.state, "sent");
  assert.equal(sent.document.id, document.document.id);
  assert.equal(sent.document.test, true);

  await panelRequest(terminalA, `/cash/${charged.id}/close`, { countedCash: "1550.00" });
  const [summary, sales, purchases, stock, cash, accounts] = await Promise.all([
    panelRequest(terminalB, "/store-day"), ...["sales", "purchases", "stock", "cash", "accounts"].map(kind => panelRequest(terminalB, `/reports/${kind}`)),
  ]);
  assert.deepEqual([summary.purchases.amount, summary.sales.amount, summary.refunds.amount, summary.netSales, summary.availableCount],
    ["1600.00", "2500.00", "1250.00", "1250.00", 1]);
  assert.deepEqual([summary.cash.isOpen, summary.cash.expectedCash, summary.cash.countedCash, summary.cash.difference],
    [false, "1550.00", "1550.00", "0.00"]);
  assert.deepEqual(summary.custody, { usd: "25.00", eur: "0.00", fineGrams: "1.875000" });
  assert.deepEqual(summary.outstanding, { customerTry: "1250.00", supplierTry: "2400.00", customerFine: "1.250000", supplierFine: "2.500000" });
  assert.deepEqual(sales.data.rows.filter(row => row.kind === "sale").map(row => row.id).sort(), [first.id, winner.id].sort());
  assert.equal(sales.data.rows.find(row => row.kind === "refund").recordId, winner.id);
  assert.equal(purchases.data.rows[0].recordId, purchaseId);
  assert.deepEqual([stock.data.current.count, stock.data.available[0].barcode], [1, codes[1]]);
  assert.deepEqual(stock.data.movements.map(row => row.kind).sort(), ["received", "received", "returned", "sold", "sold"]);
  assert.equal(cash.data.cashChange, "-450.00");
  assert.equal(cash.data.movements.filter(row => row.dayId === charged.id && row.unit === "TRY").length, 5);
  assert.ok(accounts.data.movements.some(row => row.id === collected.id && row.saleId === first.id));

  await terminalB.goto(base + "/panel");
  await terminalB.getByRole("heading", { name: "Mağaza Özeti", exact: true }).waitFor();
  await terminalB.getByRole("link", { name: "Kapanış sayımı · 1.550,00 TL", exact: true }).waitFor();
  await capture(terminalB, "magaza-ozeti");
  await terminalB.goto(base + `/panel/raporlar?sube=1&rapor=satis&donem=daily&baslangic=${summary.businessDate}`);
  const source = terminalB.locator(`a[href*="satis=${winner.id}"]`).first();
  await source.waitFor();
  await source.click();
  await terminalB.getByRole("heading", { name: "Satış detayı", exact: true }).waitFor();
  await capture(terminalB, "rapordan-satisa");
  await writeFile(join(output, "references.json"), JSON.stringify({
    day: summary.businessDate, purchase: purchaseId, firstSale: first.id, secondSale: winner.id, refund: returned.id, collection: collected.id,
    document: sent.document.id, cashDay: charged.id, customer: customer.id, supplier: supplier.id, barcodes: codes,
  }, null, 2) + "\n");
  console.log("Özet: 1.600 TL alım · 2.500 brüt · 1.250 iade/net · 1 stok · kasa 1.550 fark 0 · 25 USD · 1,875000 has g.");
  console.log("Cari: müşteri 1.250 TL / 1,250000 has g, tedarikçi 2.400 TL / 2,500000 has g. Test e-Arşiv aynı UUID ile gönderildi.");
}

async function prices() {
  await writeFile(join(control, "start-rate"), "");
  const pages = [tv, windowDisplay];
  await Promise.all(pages.map((page, index) => page.goto(base + (index ? "/vitrin" : "/tv"))));
  async function wait(amount, version, state) {
    await Promise.all(pages.map(page => page.waitForFunction(({ amount, version, state }) =>
      document.querySelector('[data-testid="price-amount"]')?.textContent === amount &&
      document.querySelector('[data-testid="price-version"]')?.textContent === version &&
      document.querySelector('[data-testid="price-status"]')?.textContent === state,
    { amount, version, state }, { timeout: 40_000 })));
    console.log(`TV ve vitrin: ${amount} TL / v${version} / ${state}`);
  }
  await wait("5050.00", "1", "FRESH");
  await writeFile(join(control, "advance-rate"), "");
  await wait("5155.00", "2", "FRESH");
  await wait("5155.00", "2", "STALE");
  await Promise.all([capture(tv, "tv-bayat"), capture(windowDisplay, "vitrin-bayat")]);
  await writeFile(join(control, "resume-rate"), "");
  await wait("5255.00", "3", "FRESH");
  await Promise.all([capture(tv, "tv-toparlanma"), capture(windowDisplay, "vitrin-toparlanma")]);
}

try {
  console.log(`${channel ?? "Chromium"} ${browser.version()} · ${process.env.PLAYWRIGHT_HEADED === "1" ? "pencereli" : "başsız"} · iki bağımsız profil ve TV/vitrin`);
  await commerce();
  await prices();
  assert.deepEqual(errors, []);
} catch (error) {
  await Promise.all([capture(terminalA, "hata-a").catch(() => {}), capture(terminalB, "hata-b").catch(() => {})]);
  throw error;
} finally {
  await browser.close();
}
