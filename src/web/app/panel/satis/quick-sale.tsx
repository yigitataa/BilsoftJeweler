"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import type { AccountParty } from "../cari/accounts";
import { decimalText } from "../decimal-text";
import { usePanelBranch } from "../panel-session";
import styles from "../panel.module.css";
import { branchValue, cashLink, recordId, saleLink, stockLink, type PanelQuery } from "../record-links";
import { stockBarcode } from "../stok/code128";
import { decimalInput, paymentErrors, type PaymentLine, type PaymentSettings } from "../odemeler/payment-api";
import { newTender, PaymentBreakdown, SplitEditor, type SplitQuote, type Tender } from "./split-payment";
import { DocumentDisclosure, SaleDocument } from "../belgeler/e-documents";
import { ReceiptButton } from "../belgeler/receipt-preview";
import saleStyles from "./sale.module.css";

type Permissions = { canSell: boolean; canReturn: boolean };
type Quote = {
  barcode: string; productName: string; fineness: number; physicalGrams: string;
  fineGrams: string; salePriceTry: string; available: boolean; supplierReturned?: boolean;
};
type Sale = {
  id: string; barcode: string; productName: string; amount: string; cashAmount: string;
  customerId: string | null; businessDate: string; cashDayId: string;
  lines: { barcode: string; productName: string; amount: string }[];
  payments?: PaymentLine[];
};
type Refund = { id: string; saleId: string; amount: string; businessDate: string; cashDayId: string; cardMovementId?: string };
type SaleDetails = { sale: Sale; refund: Refund | null; balance?: { due: string; refundableCash: string } };
type Notice = { text: string; error?: boolean; needsCash?: boolean };
type Action = "permissions" | "scan" | "sell" | "find" | "refund" | "preview" | "pos-rules";

const dateText = (value: string) => value.split("-").reverse().join(".");
const cashProblems = new Set(["cash_not_open", "cash_closed", "previous_day_open"]);
const errorMessages: Record<string, string> = {
  ...paymentErrors,
  cash_not_open: "Bugünün açık kasası bulunamadı. Kasa ekranından açılışı kontrol edin.",
  cash_closed: "Kasa kapalı. Bugünün açık kasası gerekli.",
  previous_day_open: "Önceki iş gününün kasası açık. Bugünün açık kasası gerekli.",
  piece_unavailable: "Bu parça satılmış. Stok durumunu kontrol edin.",
  price_changed: "Bir kartın satış fiyatı değişti. İlgili satırı çıkarıp barkodu yeniden okutun.",
  duplicate_barcode: "Bu barkod sepette zaten var.",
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
  const [split, setSplit] = useState(false);
  const [tenders, setTenders] = useState<Tender[]>([]);
  const [posRules, setPosRules] = useState<PaymentSettings["rules"]>([]);
  const [creditApproved, setCreditApproved] = useState(false);
  const [paymentQuote, setPaymentQuote] = useState<{ draftKey: string; quote: SplitQuote }>();
  const [posResult, setPosResult] = useState("");
  const [posRefundApproved, setPosRefundApproved] = useState(false);
  const [customerLoadFailed, setCustomerLoadFailed] = useState(false);
  const [active, setActive] = useState<Action>();
  const [barcode, setBarcode] = useState("");
  const [quote, setQuote] = useState<Quote>();
  const [basket, setBasket] = useState<Quote[]>([]);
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
      if (action === "sell" && ["payment_quote_changed", "rate_stale", "rate_unavailable", "pos_rule_missing"].includes(status)) {
        setPaymentQuote(undefined);
        setPosResult("");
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

  const canChooseCustomer = permissions?.canSell === true && basket.length > 0;
  useEffect(() => {
    if (canChooseCustomer && !customers) void loadCustomers();
  }, [canChooseCustomer, customers, loadCustomers]);

  async function scan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const code = barcode.trim().toUpperCase();
    setQuote(undefined);
    if (!stockBarcode.test(code)) {
      setNotice({ text: "Etiketteki barkod kodunu girin.", error: true });
      return;
    }
    setBarcode("");
    if (basket.some((line) => line.barcode === code)) {
      setNotice({ text: errorMessages.duplicate_barcode, error: true });
      return;
    }
    if (basket.length >= 100) {
      setNotice({ text: "Bir sepete en fazla 100 parça eklenebilir.", error: true });
      return;
    }

    const result = await perform<Quote>("scan", `/inventory/pieces/${code}`);
    if (!result) return;
    setQuote(result);
    if (result.available) {
      saleAttempt.current = null;
      setBasket((current) => [...current, result]);
    }
  }

  function updateTenders(rows: Tender[]) {
    setTenders(rows);
    setPaymentQuote(undefined);
    setPosResult("");
    saleAttempt.current = null;
  }

  async function toggleSplit() {
    setSplit(!split);
    setCreditApproved(false);
    updateTenders(split ? [] : [newTender()]);
    if (!split) {
      const settings = await perform<PaymentSettings>("pos-rules", "/payments/pos-rules");
      if (settings) setPosRules(settings.rules);
    }
  }

  async function preview() {
    const result = await perform<SplitQuote>("preview", "/sales/payment-quote", draft);
    if (result) {
      if (paymentQuote?.quote.quoteToken !== result.quoteToken) saleAttempt.current = null;
      setPaymentQuote({ draftKey, quote: result });
      setPosResult("");
    }
  }

  async function sell() {
    if (!basket.length || pending.current) return;
    if (!split && customerId && due === null) {
      setNotice({ text: "Nakit tutarı sıfır ile satış toplamı arasında olmalı.", error: true });
      return;
    }
    if (split && (!confirmedQuote || (hasCard && posResult !== "approved"))) return;
    saleAttempt.current ??= crypto.randomUUID();
    const lines = basket.map(({ barcode, salePriceTry }) => ({ barcode, expectedAmount: salePriceTry }));
    const result = await perform<Sale>("sell", "/sales", {
      ...(lines.length === 1 ? lines[0] : { lines }), requestId: saleAttempt.current,
      ...(split ? { payments: draft.payments, customerId: draft.customerId, creditApproved,
        quoteToken: confirmedQuote?.quoteToken, posApproved: posResult === "approved" } :
        customerId ? { customerId, cashAmount: decimalInput(cashAmount) } : {}),
    });
    if (!result) return;
    setReceipt(result);
    setQuote(undefined);
    setBasket([]);
    setBarcode("");
    setCustomerId("");
    setCashAmount("0");
    setSplit(false);
    setCreditApproved(false);
    updateTenders([]);
    barcodeInput.current?.focus();
  }

  async function findSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const id = reference.trim();
    setDetails(undefined);
    setPosRefundApproved(false);
    if (!recordId.test(id)) {
      setNotice({ text: "Satış kaydındaki referansı girin.", error: true });
      return;
    }
    const result = await perform<SaleDetails>("find", `/sales/${id}`);
    if (result) setDetails(result);
  }

  async function refund() {
    if (!details || details.refund || pending.current) return;
    const result = await perform<Refund>("refund",
      `/sales/${details.sale.id}/refund${posRefundApproved ? "?posRefundApproved=true" : ""}`, {});
    if (result) setDetails({ ...details, refund: result });
  }

  const total = centsText(basket.reduce((sum, line) => sum + BigInt(line.salePriceTry.replace(".", "")), BigInt(0)));
  const draft = { total, customerId: customerId || undefined, creditApproved, payments: tenders.map((row) => ({
    method: row.method, unit: row.unit, quantity: decimalInput(row.quantity),
    ...(row.method === "card" ? { bank: row.bank, installments: row.installments } : {}),
  })) };
  const draftKey = JSON.stringify([draft, basket.map((row) => row.barcode)]);
  const confirmedQuote = paymentQuote?.draftKey === draftKey ? paymentQuote.quote : undefined;
  const hasCard = confirmedQuote?.payments.some((line) => line.method === "card");
  const refundHasCard = details?.sale.payments?.some((line) => line.method === "card");
  const due = basket.length && customerId ? subtractCash(total, cashAmount.trim().replace(",", ".")) : null;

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
                onChange={(event) => { setBarcode(event.target.value); setQuote(undefined); }}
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
              {!quote.available && <p className={styles.error}>
                {quote.supplierReturned ? "Bu parça tedarikçiye iade edilmiş." : "Bu parça satılmış."}
              </p>}
            </> : <p className={styles.hint}>{active === "scan" ? "Barkod aranıyor…" : "Henüz parça seçilmedi."}</p>}
          </div>
        </section>
        <section className={styles.surface} aria-labelledby="basket-title">
          <header className={styles.sectionBar}><h2 id="basket-title">Satış sepeti</h2>
            <span className={styles.counter}>{basket.length} satır</span></header>
          <table className={styles.table} aria-labelledby="basket-title">
            <thead><tr><th>Parça / barkod</th><th>Ayar ve ağırlık</th><th>Tutar</th><th>İşlem</th></tr></thead>
            <tbody>{basket.map((line) => <tr key={line.barcode}>
              <th scope="row">{line.productName}<br /><code>{line.barcode}</code></th>
              <td>{line.fineness} milyem · {decimalText(line.physicalGrams, "g")}<br />{decimalText(line.fineGrams, "g")} has</td>
              <td>{decimalText(line.salePriceTry, "TL")}</td>
              <td><button type="button" className={styles.secondaryButton} disabled={Boolean(active)}
                aria-label={`${line.barcode} satırını çıkar`} onClick={() => {
                  setBasket((current) => current.filter((item) => item.barcode !== line.barcode));
                  saleAttempt.current = null;
                  setNotice(undefined);
                  if (quote?.barcode === line.barcode) setQuote(undefined);
                  barcodeInput.current?.focus();
                }}>Çıkar</button></td>
            </tr>)}</tbody>
          </table>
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
              setCreditApproved(false);
              setPosResult("");
              saleAttempt.current = null;
            }}>
              <option value="">{split ? "Müşterisiz satış" : "Müşterisiz nakit satış"}</option>
              {customers?.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
            </select>
            {canChooseCustomer && customerLoadFailed && <button className={styles.secondaryButton} type="button" onClick={loadCustomers}>
              Müşteri listesini yeniden yükle
            </button>}
            {customerId && !split && <>
              <label htmlFor="sale-cash">Alınan nakit (TL)</label>
              <input id="sale-cash" inputMode="decimal" value={cashAmount} readOnly={Boolean(active)}
                onChange={(event) => { setCashAmount(event.target.value); saleAttempt.current = null; }} />
              <dl className={styles.ledger}><div><dt>Müşteri carisine</dt>
                <dd>{due === null ? "—" : decimalText(due, "TL")}</dd></div></dl>
            </>}
          </div>
          <button className={styles.secondaryButton} type="button" disabled={Boolean(active) || !basket.length}
            onClick={() => void toggleSplit()}>{split ? "Standart ödemeye dön" : "Karma ödeme / taksit"}</button>
          {split && <>
            <SplitEditor tenders={tenders} rules={posRules} busy={Boolean(active)} onChange={updateTenders} />
            {customerId && <label><input type="checkbox" checked={creditApproved} disabled={Boolean(active)}
              onChange={(event) => {
                setCreditApproved(event.target.checked);
                setPosResult("");
                saleAttempt.current = null;
              }} /> Açık tutarın cariye veresiye yazılmasını onaylıyorum</label>}
            <button className={styles.secondaryButton} type="button" disabled={Boolean(active) || !basket.length}
              onClick={() => void preview()}>Ödemeleri hesapla</button>
            {confirmedQuote && <div aria-live="polite" className={styles.stack}>
              <PaymentBreakdown payments={confirmedQuote.payments} />
              <p>Tahsilat {decimalText(confirmedQuote.paid, "TL")} · Cari {decimalText(confirmedQuote.due, "TL")}</p>
              {hasCard && <div className={saleStyles.tender}><label htmlFor="sale-pos-result">POS işlem sonucu</label>
                <select id="sale-pos-result" value={posResult} disabled={Boolean(active)}
                onChange={(event) => setPosResult(event.target.value)}>
                <option value="">POS sonucunu seçin</option><option value="approved">Onaylandı</option><option value="declined">Reddedildi</option>
              </select></div>}
              {posResult === "declined" && <p className={styles.error} role="alert">POS ödemesi reddedildi. Ödeme bileşenini kontrol edin.</p>}
            </div>}
          </>}
          <dl className={`${styles.total} ${saleStyles.paymentTotal}`}><div><dt>Ödeme toplamı</dt>
            <dd data-testid="sale-total">{basket.length ? decimalText(total, "TL") : "—"}</dd></div></dl>
          <button className={styles.primaryButton} type="button" disabled={Boolean(active) || !basket.length || (split && (!confirmedQuote || Boolean(hasCard && posResult !== "approved")))} onClick={sell}>
            {active === "sell" ? "Kaydediliyor…" : "Satışı onayla"}
          </button>
          {receipt && <div className={saleStyles.receipt} role="status">
            <strong>Satış kaydedildi · {decimalText(receipt.amount, "TL")}</strong>
            {receipt.payments && <PaymentBreakdown payments={receipt.payments} branchId={branch.id} cashDayId={receipt.cashDayId} />}
            {receipt.customerId && !receipt.payments && <span>Nakit {decimalText(receipt.cashAmount, "TL")} · Cari {
              decimalText(subtractCash(receipt.amount, receipt.cashAmount) ?? "0.00", "TL")}</span>}
            <label htmlFor="sale-receipt">Satış referansı</label>
            <input id="sale-receipt" readOnly value={receipt.id} onFocus={(event) => event.currentTarget.select()} />
            {permissions.canReturn && <Link className={styles.recordLink} href={saleLink(branch.id, receipt.id)}>Satış detayı</Link>}
            {receipt.cashAmount !== "0.00" && <Link className={styles.recordLink} href={cashLink(branch.id, receipt.cashDayId, receipt.id)}>Kasa hareketi</Link>}
            {receipt.lines.length === 1 &&
              <Link className={styles.recordLink} href={stockLink(branch.id, receipt.barcode)}>Parça kaydı</Link>}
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
              readOnly={Boolean(active)} onChange={(event) => { setReference(event.target.value); setDetails(undefined); setPosRefundApproved(false); }} />
            <button className={styles.secondaryButton} type="submit" disabled={Boolean(active)}>Satışı bul</button>
          </div>
        </form>
        {active === "find" && <p role="status">Satış detayı yükleniyor…</p>}
        {details && <div className={`${saleStyles.receipt} ${saleStyles.refundDetails}`} aria-live="polite">
          <h3>Satış detayı</h3>
          {details.sale.lines.length === 1 ? <p className={styles.product}>
            {details.sale.productName}<code>{details.sale.barcode}</code></p> :
            <table className={styles.table} aria-label="Satış satırları">
              <thead><tr><th>Parça</th><th>Barkod</th><th>Satır tutarı</th></tr></thead>
              <tbody>{details.sale.lines.map((line) => <tr key={line.barcode}>
                <th scope="row">{line.productName}</th>
                <td><Link className={styles.recordLink} href={stockLink(branch.id, line.barcode)}>{line.barcode}</Link></td>
                <td>{decimalText(line.amount, "TL")}</td>
              </tr>)}</tbody>
            </table>}
          <dl className={styles.ledger}>
            <div><dt>Satış iş günü</dt><dd>{dateText(details.sale.businessDate)}</dd></div>
            <div><dt>Satış tutarı</dt><dd>{decimalText(details.sale.amount, "TL")}</dd></div>
            <div><dt>Satışta tahsil edilen nakit</dt><dd>{decimalText(details.sale.cashAmount, "TL")}</dd></div>
            <div><dt>Nakit iade tutarı</dt><dd>{decimalText(
              details.refund?.amount ?? details.balance?.refundableCash ?? details.sale.amount, "TL")}</dd></div>
            {details.balance && !details.refund && <div><dt>Kapanacak cari borç</dt>
              <dd>{decimalText(details.balance.due, "TL")}</dd></div>}
          </dl>
          <ReceiptButton sale id={details.sale.id} label="Satış fişi önizle" />
          <DocumentDisclosure key={details.sale.id} label="e-Fatura / e-Arşiv">
            <SaleDocument id={details.sale.id} refunded={Boolean(details.refund)} />
          </DocumentDisclosure>
          {details.sale.payments && <PaymentBreakdown payments={details.sale.payments} branchId={branch.id} cashDayId={details.sale.cashDayId} />}
          {details.sale.lines.length === 1 &&
            <Link className={styles.recordLink} href={stockLink(branch.id, details.sale.barcode)}>Parça kaydı</Link>}
          {details.sale.cashAmount !== "0.00" &&
            <Link className={styles.recordLink} href={cashLink(branch.id, details.sale.cashDayId, details.sale.id)}>Satışın kasa hareketi</Link>}
          {details.refund && details.refund.amount !== "0.00" &&
            <Link className={styles.recordLink} href={cashLink(branch.id, details.refund.cashDayId, details.refund.id)}>İadenin kasa hareketi</Link>}
          {details.refund?.cardMovementId && <Link className={styles.recordLink}
            href={cashLink(branch.id, details.refund.cashDayId, details.refund.cardMovementId)}>POS iade hareketi</Link>}
          {refundHasCard && !details.refund && <label><input type="checkbox" checked={posRefundApproved}
            disabled={Boolean(active)} onChange={(event) => setPosRefundApproved(event.target.checked)} /> POS iadesi onaylandı</label>}
          {details.refund ? <p role="status">Tam iade kaydedildi · {dateText(details.refund.businessDate)}</p> :
            <button className={styles.primaryButton} type="button" disabled={Boolean(active) || Boolean(refundHasCard && !posRefundApproved)} onClick={refund}>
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
  return due < BigInt(0) ? null : centsText(due);
}

function centsText(amount: bigint) {
  const centsPerLira = BigInt(100);
  return `${amount / centsPerLira}.${String(amount % centsPerLira).padStart(2, "0")}`;
}
