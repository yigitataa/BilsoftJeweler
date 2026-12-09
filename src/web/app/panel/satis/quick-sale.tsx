"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import type { AccountParty } from "../cari/accounts";
import { decimalText } from "../decimal-text";
import { usePanelBranch } from "../panel-session";
import styles from "../panel.module.css";
import { branchValue, cashLink, recordId, saleLink, stockLink, type PanelQuery } from "../record-links";
import { stockBarcode } from "../stok/code128";
import saleStyles from "./sale.module.css";

type Permissions = { canSell: boolean; canReturn: boolean };
type Quote = {
  barcode: string; productName: string; fineness: number; physicalGrams: string;
  fineGrams: string; salePriceTry: string; available: boolean;
};
type Sale = {
  id: string; barcode: string; productName: string; amount: string; cashAmount: string;
  customerId: string | null; businessDate: string; cashDayId: string;
};
type Refund = { id: string; saleId: string; amount: string; businessDate: string; cashDayId: string };
type SaleDetails = { sale: Sale; refund: Refund | null; balance?: { due: string; refundableCash: string } };
type Notice = { text: string; error?: boolean; needsCash?: boolean };
type Action = "permissions" | "scan" | "sell" | "find" | "refund";

const dateText = (value: string) => value.split("-").reverse().join(".");
const cashProblems = new Set(["cash_not_open", "cash_closed", "previous_day_open"]);
const errorMessages: Record<string, string> = {
  cash_not_open: "Bugünün açık kasası bulunamadı. Kasa ekranından açılışı kontrol edin.",
  cash_closed: "Kasa kapalı. Bugünün açık kasası gerekli.",
  previous_day_open: "Önceki iş gününün kasası açık. Bugünün açık kasası gerekli.",
  piece_unavailable: "Bu parça satılmış. Stok durumunu kontrol edin.",
  price_changed: "Kartın satış fiyatı değişti. Barkodu yeniden okutup tutarı onaylayın.",
  sale_conflict: "Bu işlem anahtarı farklı bir satış isteğinde kullanılmış. Barkodu yeniden okutun.",
  already_refunded: "Bu satışın tam iadesi daha önce kaydedilmiş.",
  exchange_sale: "Takas iadesi için Hurda ve Altın Kasası ekranında asıl takas referansını kullanın.",
};

export function QuickSale({ query }: { query: PanelQuery }) {
  const { branch } = usePanelBranch();
  const initialReference = branchValue(query, branch.id, "satis", recordId);
  return <SaleDesk key={initialReference ?? "quick-sale"} initialReference={initialReference} />;
}

function SaleDesk({ initialReference }: { initialReference?: string }) {
  const { branch, expire, refreshSession } = usePanelBranch();
  const base = `/api/panel/branches/${branch.id}`;
  const [permissions, setPermissions] = useState<Permissions>();
  const [customers, setCustomers] = useState<AccountParty[]>();
  const [customerId, setCustomerId] = useState("");
  const [cashAmount, setCashAmount] = useState("0");
  const [customerLoadFailed, setCustomerLoadFailed] = useState(false);
  const [active, setActive] = useState<Action>();
  const [barcode, setBarcode] = useState("");
  const [quote, setQuote] = useState<Quote>();
  const [receipt, setReceipt] = useState<Sale>();
  const [reference, setReference] = useState(initialReference ?? "");
  const [details, setDetails] = useState<SaleDetails>();
  const [notice, setNotice] = useState<Notice>();
  const barcodeInput = useRef<HTMLInputElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const saleAttempt = useRef<string | null>(null);

  const perform = useCallback(async function request<T>(action: Action, path: string, body?: object) {
    const signal = lifetime.current?.signal;
    if (!signal || pending.current) return;
    pending.current = true;
    setActive(action);
    setNotice(undefined);
    const report = (text: string, needsCash = false) => setNotice({ text, error: true, needsCash });
    try {
      const response = await fetch(base + path, {
        cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      if (signal.aborted) return;
      if (response.status === 401) {
        expire();
        return;
      }
      if (response.ok) {
        const result = await response.json() as T;
        if (!signal.aborted) return result;
        return;
      }

      const problem = await response.json().catch(() => null) as { status?: string } | null;
      if (signal.aborted) return;
      const status = problem?.status ?? "";
      if (action === "sell" && ["price_changed", "piece_unavailable", "sale_conflict"].includes(status)) {
        setQuote(undefined);
        saleAttempt.current = null;
      }
      if (response.status === 403 || (response.status === 404 && action === "permissions")) {
        refreshSession();
        report("Bu şubede işlem yetkiniz yok.");
      } else if (response.status === 404) {
        report(action === "scan" || action === "sell" ? "Bu şubede barkodla eşleşen parça bulunamadı."
          : "Bu şubede satış bulunamadı.");
      } else {
        report((Object.hasOwn(errorMessages, status) && errorMessages[status]) ||
          (response.status === 400 ? "İşlem bilgilerini kontrol edin." : unavailable(action)), cashProblems.has(status));
      }
    } catch {
      if (!signal.aborted) report(unavailable(action));
    } finally {
      if (!signal.aborted) {
        pending.current = false;
        setActive(undefined);
      }
    }
  }, [base, expire, refreshSession]);

  const load = useCallback(async () => {
    const result = await perform<Permissions>("permissions", "/sales");
    if (!result) return;
    setPermissions(result);
    if (result.canReturn && initialReference) {
      const sale = await perform<SaleDetails>("find", `/sales/${initialReference}`);
      if (sale) setDetails(sale);
    }
  }, [initialReference, perform]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    pending.current = false;
    void load();
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (permissions?.canSell && !initialReference) barcodeInput.current?.focus();
  }, [initialReference, permissions]);

  const loadCustomers = useCallback(async () => {
    const signal = lifetime.current?.signal;
    if (!signal) return;
    setCustomerLoadFailed(false);
    try {
      const response = await fetch(base + "/accounts", {
        cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (signal.aborted) return;
      if (response.status === 401) { expire(); return; }
      if (!response.ok) throw new Error("Customers unavailable");
      const { parties } = await response.json() as { parties: AccountParty[] };
      if (!signal.aborted) setCustomers(parties.filter(({ kind }) => kind === "customer"));
    } catch {
      if (!signal.aborted) setCustomerLoadFailed(true);
    }
  }, [base, expire]);

  const canChooseCustomer = permissions?.canSell === true && quote?.available === true;
  useEffect(() => {
    if (canChooseCustomer && !customers) void loadCustomers();
  }, [canChooseCustomer, customers, loadCustomers]);

  async function scan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const code = barcode.trim().toUpperCase();
    setQuote(undefined);
    saleAttempt.current = null;
    if (!stockBarcode.test(code)) {
      setNotice({ text: "Etiketteki barkod kodunu girin.", error: true });
      return;
    }

    const result = await perform<Quote>("scan", `/inventory/pieces/${code}`);
    if (result) setQuote(result);
  }

  async function sell() {
    if (!quote?.available || pending.current) return;
    if (customerId && due === null) {
      setNotice({ text: "Nakit tutarı sıfır ile satış toplamı arasında olmalı.", error: true });
      return;
    }
    saleAttempt.current ??= crypto.randomUUID();
    const result = await perform<Sale>("sell", "/sales", {
      barcode: quote.barcode, expectedAmount: quote.salePriceTry, requestId: saleAttempt.current,
      ...(customerId ? { customerId, cashAmount: cashAmount.trim().replace(",", ".") } : {}),
    });
    if (!result) return;
    setReceipt(result);
    setQuote(undefined);
    setBarcode("");
    setCustomerId("");
    setCashAmount("0");
    saleAttempt.current = null;
    barcodeInput.current?.focus();
  }

  async function findSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const id = reference.trim();
    setDetails(undefined);
    if (!recordId.test(id)) {
      setNotice({ text: "Satış kaydındaki referansı girin.", error: true });
      return;
    }
    const result = await perform<SaleDetails>("find", `/sales/${id}`);
    if (result) setDetails(result);
  }

  async function refund() {
    if (!details || details.refund || pending.current) return;
    const result = await perform<Refund>("refund", `/sales/${details.sale.id}/refund`, {});
    if (result) setDetails({ ...details, refund: result });
  }

  const due = quote && customerId ? subtractCash(quote.salePriceTry, cashAmount.trim().replace(",", ".")) : null;

  if (!permissions) {
    return <section className={`${styles.surface} ${saleStyles.content}`} aria-label="Satış erişimi">
      {active || !notice ? <p role="status">Satış yetkileri yükleniyor…</p> : <>
        <p className={styles.error} role="alert">{notice.text}</p>
        <button className={styles.secondaryButton} type="button" onClick={load}>Tekrar dene</button>
      </>}
    </section>;
  }

  if (!permissions.canSell && !permissions.canReturn) {
    return <p>Bu şubede satış ve iade yetkiniz yok.</p>;
  }

  return <div className={styles.stack}>
    {notice && <p className={notice.error ? styles.error : undefined} role={notice.error ? "alert" : "status"}>
      {notice.text} {notice.needsCash && <Link className={styles.recordLink} href="/panel/kasa">Kasa ekranını aç</Link>}
    </p>}
    {permissions.canSell && <div className={`${styles.saleGrid} ${saleStyles.workspace}`}>
      <div className={styles.stack}>
        <form className={styles.scan} onSubmit={scan}>
          <label htmlFor="sale-barcode">Ürün barkodu</label>
          <div className={styles.inputRow}>
            <div className={styles.scanField}>
              <span className={styles.barcodeIcon} aria-hidden="true" />
              <input id="sale-barcode" ref={barcodeInput} value={barcode} readOnly={Boolean(active)}
                aria-describedby="sale-barcode-hint" autoComplete="off" spellCheck={false} maxLength={16}
                onChange={(event) => { setBarcode(event.target.value); setQuote(undefined); saleAttempt.current = null; }}
                placeholder="Okutun veya yazın" />
            </div>
            <button className={styles.primaryButton} type="submit" disabled={Boolean(active)}>Ara</button>
          </div>
          <p className={styles.hint} id="sale-barcode-hint">Barkodu okutun veya yazıp <kbd>Enter</kbd> tuşuna basın.</p>
        </form>

        <section className={styles.surface} aria-labelledby="piece-title">
          <header className={styles.sectionBar}><h2 id="piece-title">Satılacak parça</h2></header>
          <div className={saleStyles.content} aria-live="polite">
            {quote ? <>
              <p className={styles.product}>{quote.productName}<code>{quote.barcode}</code></p>
              <dl className={styles.ledger}>
                <div><dt>Ayar / milyem</dt><dd>{quote.fineness} milyem</dd></div>
                <div><dt>Fiziksel gram</dt><dd>{decimalText(quote.physicalGrams, "g")}</dd></div>
                <div><dt>Has gram</dt><dd>{decimalText(quote.fineGrams, "g")}</dd></div>
                <div><dt>Sabit satış fiyatı</dt><dd>{decimalText(quote.salePriceTry, "TL")}</dd></div>
              </dl>
              {!quote.available && <p className={styles.error}>Bu parça satılmış.</p>}
            </> : <p className={styles.hint}>{active === "scan" ? "Barkod aranıyor…" : "Henüz parça seçilmedi."}</p>}
          </div>
        </section>
      </div>

      <section className={styles.surface} aria-labelledby="payment-title">
        <header className={styles.sectionBar}><h2 id="payment-title">Ödeme</h2></header>
        <div className={saleStyles.content}>
          <div className={saleStyles.tender}>
            <label htmlFor="sale-customer">Müşteri</label>
            <select id="sale-customer" value={customerId} disabled={Boolean(active) || !canChooseCustomer} onChange={(event) => {
              setCustomerId(event.target.value);
              setCashAmount("0");
              saleAttempt.current = null;
            }}>
              <option value="">Müşterisiz nakit satış</option>
              {customers?.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
            </select>
            {canChooseCustomer && customerLoadFailed && <button className={styles.secondaryButton} type="button" onClick={loadCustomers}>
              Müşteri listesini yeniden yükle
            </button>}
            {customerId && <>
              <label htmlFor="sale-cash">Alınan nakit (TL)</label>
              <input id="sale-cash" inputMode="decimal" value={cashAmount} readOnly={Boolean(active)}
                onChange={(event) => { setCashAmount(event.target.value); saleAttempt.current = null; }} />
              <dl className={styles.ledger}><div><dt>Müşteri carisine</dt>
                <dd>{due === null ? "—" : decimalText(due, "TL")}</dd></div></dl>
            </>}
          </div>
          <dl className={`${styles.total} ${saleStyles.paymentTotal}`}><div><dt>Ödeme toplamı</dt>
            <dd data-testid="sale-total">{quote ? decimalText(quote.salePriceTry, "TL") : "—"}</dd></div></dl>
          <button className={styles.primaryButton} type="button" disabled={Boolean(active) || !quote?.available} onClick={sell}>
            {active === "sell" ? "Kaydediliyor…" : "Satışı onayla"}
          </button>
          {receipt && <div className={saleStyles.receipt} role="status">
            <strong>Satış kaydedildi · {decimalText(receipt.amount, "TL")}</strong>
            {receipt.customerId && <span>Nakit {decimalText(receipt.cashAmount, "TL")} · Cari {
              decimalText(subtractCash(receipt.amount, receipt.cashAmount) ?? "0.00", "TL")}</span>}
            <label htmlFor="sale-receipt">Satış referansı</label>
            <input id="sale-receipt" readOnly value={receipt.id} onFocus={(event) => event.currentTarget.select()} />
            {permissions.canReturn && <Link className={styles.recordLink} href={saleLink(branch.id, receipt.id)}>Satış detayı</Link>}
            {receipt.cashAmount !== "0.00" && <Link className={styles.recordLink} href={cashLink(branch.id, receipt.cashDayId, receipt.id)}>Kasa hareketi</Link>}
            <Link className={styles.recordLink} href={stockLink(branch.id, receipt.barcode)}>Parça kaydı</Link>
          </div>}
        </div>
      </section>
    </div>}

    {permissions.canReturn && <section className={styles.surface} aria-labelledby="refund-title">
      <header className={styles.sectionBar}><h2 id="refund-title">Tam iade</h2></header>
      <div className={saleStyles.content}>
        <form className={saleStyles.reference} onSubmit={findSale}>
          <label htmlFor="refund-reference">Asıl satış referansı</label>
          <div className={styles.inputRow}>
            <input id="refund-reference" value={reference} maxLength={36} autoComplete="off" spellCheck={false}
              readOnly={Boolean(active)} onChange={(event) => { setReference(event.target.value); setDetails(undefined); }} />
            <button className={styles.secondaryButton} type="submit" disabled={Boolean(active)}>Satışı bul</button>
          </div>
        </form>
        {active === "find" && <p role="status">Satış detayı yükleniyor…</p>}
        {details && <div className={`${saleStyles.receipt} ${saleStyles.refundDetails}`} aria-live="polite">
          <h3>Satış detayı</h3>
          <p className={styles.product}>{details.sale.productName}<code>{details.sale.barcode}</code></p>
          <dl className={styles.ledger}>
            <div><dt>Satış iş günü</dt><dd>{dateText(details.sale.businessDate)}</dd></div>
            <div><dt>Satış tutarı</dt><dd>{decimalText(details.sale.amount, "TL")}</dd></div>
            <div><dt>Nakit iade tutarı</dt><dd>{decimalText(
              details.refund?.amount ?? details.balance?.refundableCash ?? details.sale.amount, "TL")}</dd></div>
            {details.balance && !details.refund && <div><dt>Kapanacak cari borç</dt>
              <dd>{decimalText(details.balance.due, "TL")}</dd></div>}
          </dl>
          <Link className={styles.recordLink} href={stockLink(branch.id, details.sale.barcode)}>Parça kaydı</Link>
          {details.sale.cashAmount !== "0.00" &&
            <Link className={styles.recordLink} href={cashLink(branch.id, details.sale.cashDayId, details.sale.id)}>Satışın kasa hareketi</Link>}
          {details.refund && details.refund.amount !== "0.00" &&
            <Link className={styles.recordLink} href={cashLink(branch.id, details.refund.cashDayId, details.refund.id)}>İadenin kasa hareketi</Link>}
          {details.refund ? <p role="status">Tam iade kaydedildi · {dateText(details.refund.businessDate)}</p> :
            <button className={styles.primaryButton} type="button" disabled={Boolean(active)} onClick={refund}>
              {active === "refund" ? "Kaydediliyor…" : "Tam iadeyi onayla"}
            </button>}
        </div>}
      </div>
    </section>}
  </div>;
}

function unavailable(action: Action) {
  if (action === "sell") return "Satış sonucu alınamadı. Aynı işlemin sonucunu almak için Satışı onayla düğmesine tekrar basın.";
  if (action === "refund") return "İade sonucu alınamadı. Güncel durumu görmek için Satışı bul düğmesine basın.";
  return "Satış hizmetine ulaşılamadı. Tekrar deneyin.";
}

function subtractCash(total: string, cash: string) {
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(cash)) return null;
  const [whole, fraction = ""] = cash.split(".");
  const due = BigInt(total.replace(".", "")) - BigInt(whole + fraction.padEnd(2, "0"));
  const centsPerLira = BigInt(100);
  return due < BigInt(0) ? null : `${due / centsPerLira}.${String(due % centsPerLira).padStart(2, "0")}`;
}
