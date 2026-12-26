"use client";

import { PanelNotice } from "../panel-notice";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { decimalText } from "../decimal-text";
import styles from "../panel.module.css";
import local from "./documents.module.css";
import { dateTime, documentError, useDocumentRequest, type Receipt, type ReceiptStyle } from "./document-api";

const names: Record<string, string> = {
  sale: "Satış fişi", collection: "Müşteri tahsilat fişi", supplier_payment: "Tedarikçi ödeme fişi",
  fine_settlement: "Tedarikçi ödeme fişi",
  custody_acceptance: "Emanet kabul fişi", custody_delivery: "Emanet teslim fişi",
};
const methods: Record<string, string> = {
  cash: "Nakit", fx: "Döviz", card: "Kart", credit: "Cari borç", gold: "Fiziksel altın",
};
const units: Record<string, string> = { TRY: "TL", EA: "adet", GRAM: "g", FINE_GRAM: "has g" };
const integers = new Intl.NumberFormat("tr-TR");
const value = (amount: string, unit: string) => amount.includes(".")
  ? decimalText(amount, units[unit] ?? unit) : `${integers.format(BigInt(amount))} ${units[unit] ?? unit}`;

export function ReceiptAmounts({ receipt }: { receipt: Receipt }) {
  return <>
    {receipt.items.length > 0 && <table className={local.amounts} aria-label="Ürün satırları">
      <thead><tr><th>Ürün ve miktar</th>{!receipt.custody && <th>Tutar</th>}</tr></thead>
      <tbody>{receipt.items.map((item) => <tr key={item.reference}>
        <td>{item.description}<br />{item.reference}<br />{value(item.quantity, item.unit)}</td>
        {!receipt.custody && <td>{value(item.amount, "TRY")}</td>}
      </tr>)}</tbody>
    </table>}
    {receipt.payments.length > 0 && <table className={local.amounts} aria-label="Ödeme kalemleri">
      <thead><tr><th>Ödeme</th><th>Tutar</th></tr></thead>
      <tbody>{receipt.payments.map((payment, index) => <tr key={index}>
        <td>{methods[payment.method] ?? payment.method}{payment.rule && ` · ${payment.rule.bank}`}
          {payment.installments && ` · ${payment.installments} taksit`}
          {payment.rate && <><br />Kur {value(payment.rate, "TRY")}</>}
          {payment.method === "gold" && payment.rateSource && <><br />Altın partisi {payment.rateSource}</>}
        </td>
        <td>{value(payment.quantity, payment.unit)}
          {payment.method === "fx" && <><br />{value(payment.amountTry, "TRY")}</>}
        </td>
      </tr>)}</tbody>
    </table>}
    {!receipt.custody && <div className={local.total}>
      <p><strong>Toplam {value(receipt.total, receipt.unit)}</strong></p>
      {receipt.sourceTotal && <p>Kaynak işlem tutarı {value(receipt.sourceTotal, receipt.unit)}</p>}
      {receipt.sourceBalance && <p>İşlem sonrası kaynak borcu {value(receipt.sourceBalance, receipt.unit)}</p>}
    </div>}
  </>;
}

type Printable = { style: ReceiptStyle; receipt: Receipt };
const paper = {
  "58mm": { width: "58mm", pad: "3mm", page: "size: 58mm 297mm; margin: 0" },
  "80mm": { width: "80mm", pad: "4mm", page: "size: 80mm 297mm; margin: 0" },
  a4: { width: "210mm", pad: "8mm", page: "size: A4; margin: 10mm" },
};

export function ReceiptButton({ id, sale = false, kind, label }: {
  id: string; sale?: boolean; kind?: "custody_acceptance" | "custody_delivery"; label: string;
}) {
  const [opened, setOpened] = useState(false);
  return <>
    <button className={styles.secondaryButton} type="button" onClick={() => setOpened(true)}>{label}</button>
    {opened && <ReceiptDialog custody={Boolean(kind)} path={`/receipts/${kind ?? (sale ? "sale" : "entry")}/${id}`} close={() => setOpened(false)} />}
  </>;
}

function ReceiptDialog({ path, close, custody }: { path: string; close: () => void; custody: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const request = useDocumentRequest();
  const [loaded, setLoaded] = useState<Printable>();
  const [error, setError] = useState("");
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    request<Printable>(path, controller.signal).then(setLoaded, (problem) => {
      if (!controller.signal.aborted) setError(documentError(problem));
    });
    return () => controller.abort();
  }, [path, request]);

  const setting = loaded && paper[loaded.style.paper];
  return createPortal(<dialog className={`${local.dialog} ${custody ? "" : `${styles.dialogTheme} ${local.panelPreview}`}`} ref={ref} onClose={close} aria-label="Fiş yazdırma önizlemesi">
    <div className={local.toolbar}>
      <div className={local.previewHeading}>
        <strong>Fiş yazdırma önizlemesi</strong>
        {loaded && !custody && <small>{loaded.style.paper === "a4" ? "A4" : loaded.style.paper.replace("mm", " mm")}</small>}
      </div>
      <div className={local.actions}>
        <button className={styles.primaryButton} type="button" disabled={!loaded} onClick={() => window.print()}>Yazdır</button>
        <button className={styles.secondaryButton} type="button" onClick={() => ref.current?.close()}>Kapat</button>
      </div>
    </div>
    {error && <PanelNotice guidance="Önizlemeyi kapatıp ilgili işlem kaydından fişi yeniden açın."
      className={`${styles.error} ${local.dialogMessage}`} role="alert">{error}</PanelNotice>}
    {!error && !loaded && <p className={local.dialogMessage} role="status">Fiş yükleniyor…</p>}
    {loaded && setting && <div className={local.preview}>
      <style>{`@media print { @page { ${setting.page} } .${local.sheet} { max-width: ${setting.width}; } }`}</style>
      <article className={local.sheet} style={{
        "--receipt-width": setting.width, "--receipt-pad": setting.pad, "--receipt-font": `${loaded.style.fontSize}pt`,
      } as CSSProperties}>
        <header>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {loaded.style.logo && <img className={local.logo} src={loaded.style.logo} alt="Mağaza logosu" />}
          <strong>{loaded.style.storeName}</strong>
          {loaded.style.contact && <p>{loaded.style.contact}</p>}
          <h2>{names[loaded.receipt.kind]}</h2>
          <p>Bilgi fişi · Mali belge yerine geçmez</p>
        </header>
        <p>{dateTime.format(new Date(loaded.receipt.occurredAt))}</p>
        <p>İşlem referansı {loaded.receipt.id}</p>
        {loaded.receipt.id !== loaded.receipt.sourceId &&
          <p>{loaded.receipt.custody ? "Emanet referansı" : "Borç referansı"} {loaded.receipt.sourceId}</p>}
        {loaded.receipt.partyName && <p>Cari kart {loaded.receipt.partyName}</p>}
        {loaded.receipt.refundId && <p>Satış iade edildi · {loaded.receipt.refundId}</p>}
        <ReceiptAmounts receipt={loaded.receipt} />
        {loaded.receipt.custody && <div>
          <p>Müşteriye ait emanet</p>
          <p>Teslim alan {loaded.receipt.custody.holder} · Kaydeden {loaded.receipt.custody.actor}</p>
          {loaded.receipt.custody.physicalGrams && <p>Fiziksel ağırlık {value(loaded.receipt.custody.physicalGrams, "GRAM")}</p>}
          {loaded.receipt.custody.metalGrams && <p>Metal {value(loaded.receipt.custody.metalGrams, "GRAM")} · {loaded.receipt.custody.fineness} milyem</p>}
          {loaded.receipt.custody.note && <p>{loaded.receipt.custody.note}</p>}
        </div>}
      </article>
    </div>}
  </dialog>, document.body);
}
