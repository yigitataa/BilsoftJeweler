"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { decimalText } from "../decimal-text";
import { usePanelBranch } from "../panel-session";
import styles from "../panel.module.css";
import { stockBarcode } from "../stok/code128";
import saleStyles from "./sale.module.css";

type Permissions = { canSell: boolean; canReturn: boolean };
type Quote = {
  barcode: string; productName: string; fineness: number; physicalGrams: string;
  fineGrams: string; salePriceTry: string; available: boolean;
};
type Sale = { id: string; barcode: string; productName: string; amount: string; businessDate: string };
type Refund = { id: string; saleId: string; amount: string; businessDate: string };
type SaleDetails = { sale: Sale; refund: Refund | null };
type Notice = { text: string; error?: boolean };
type Action = "permissions" | "scan" | "sell" | "find" | "refund";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const dateText = (value: string) => value.split("-").reverse().join(".");
const errorMessages: Record<string, string> = {
  cash_not_open: "Bugünün açık kasası bulunamadı. Kasa ekranından açılışı kontrol edin.",
  cash_closed: "Kasa kapalı. Bugünün açık kasası gerekli.",
  previous_day_open: "Önceki iş gününün kasası açık. Bugünün açık kasası gerekli.",
  piece_unavailable: "Bu parça satılmış. Stok durumunu kontrol edin.",
  price_changed: "Kartın satış fiyatı değişti. Barkodu yeniden okutup tutarı onaylayın.",
  sale_conflict: "Bu işlem anahtarı farklı bir satış isteğinde kullanılmış. Barkodu yeniden okutun.",
  already_refunded: "Bu satışın tam iadesi daha önce kaydedilmiş.",
};

export function QuickSale() {
  const { branch, expire, refreshSession } = usePanelBranch();
  const base = `/api/panel/branches/${branch.id}`;
  const [permissions, setPermissions] = useState<Permissions>();
  const [active, setActive] = useState<Action>();
  const [barcode, setBarcode] = useState("");
  const [quote, setQuote] = useState<Quote>();
  const [receipt, setReceipt] = useState<Sale>();
  const [reference, setReference] = useState("");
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
    const report = (text: string) => setNotice({ text, error: true });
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
          (response.status === 400 ? "İşlem bilgilerini kontrol edin." : unavailable(action)));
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
    if (result) setPermissions(result);
  }, [perform]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    pending.current = false;
    void load();
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (permissions?.canSell) barcodeInput.current?.focus();
  }, [permissions]);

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
    saleAttempt.current ??= crypto.randomUUID();
    const result = await perform<Sale>("sell", "/sales", {
      barcode: quote.barcode, expectedAmount: quote.salePriceTry, requestId: saleAttempt.current,
    });
    if (!result) return;
    setReceipt(result);
    setQuote(undefined);
    setBarcode("");
    saleAttempt.current = null;
    barcodeInput.current?.focus();
  }

  async function findSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const id = reference.trim();
    setDetails(undefined);
    if (!uuid.test(id)) {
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
    {notice && <p className={notice.error ? styles.error : undefined} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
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
          <dl className={styles.ledger}><div><dt>Ödeme yöntemi</dt><dd>Nakit</dd></div></dl>
          <dl className={`${styles.total} ${saleStyles.paymentTotal}`}><div><dt>Ödeme toplamı</dt>
            <dd data-testid="sale-total">{quote ? decimalText(quote.salePriceTry, "TL") : "—"}</dd></div></dl>
          <button className={styles.primaryButton} type="button" disabled={Boolean(active) || !quote?.available} onClick={sell}>
            {active === "sell" ? "Kaydediliyor…" : "Satışı onayla"}
          </button>
          {receipt && <div className={saleStyles.receipt} role="status">
            <strong>Satış kaydedildi · {decimalText(receipt.amount, "TL")}</strong>
            <label htmlFor="sale-receipt">Satış referansı</label>
            <input id="sale-receipt" readOnly value={receipt.id} onFocus={(event) => event.currentTarget.select()} />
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
        {details && <div className={`${saleStyles.receipt} ${saleStyles.refundDetails}`} aria-live="polite">
          <p className={styles.product}>{details.sale.productName}<code>{details.sale.barcode}</code></p>
          <dl className={styles.ledger}>
            <div><dt>Satış iş günü</dt><dd>{dateText(details.sale.businessDate)}</dd></div>
            <div><dt>Nakit iade tutarı</dt><dd>{decimalText(details.sale.amount, "TL")}</dd></div>
          </dl>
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
