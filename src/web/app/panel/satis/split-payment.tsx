import Link from "next/link";
import { decimalText } from "../decimal-text";
import { cashLink } from "../record-links";
import styles from "../panel.module.css";
import formStyles from "../cari/accounts.module.css";
import { paymentDate, type PaymentLine, type PosRule } from "../odemeler/payment-api";

type Method = PaymentLine["method"];
export type Tender = { key: string; method: Method; unit: string; quantity: string; bank: string; installments: number };
export type SplitQuote = { total: string; paid: string; due: string; quoteToken: string; payments: PaymentLine[] };
const labels = { cash: "TL nakit", card: "Kart / POS", fx: "Döviz" };

export function newTender(): Tender {
  return { key: crypto.randomUUID(), method: "cash", unit: "TRY", quantity: "", bank: "", installments: 1 };
}

export function SplitEditor({ tenders, rules, busy, onChange }: {
  tenders: Tender[]; rules: PosRule[]; busy: boolean; onChange: (rows: Tender[]) => void;
}) {
  const banks = [...new Set(rules.map((rule) => rule.bank))];
  function update(key: string, fields: Partial<Tender>) {
    onChange(tenders.map((row) => row.key === key ? { ...row, ...fields } : row));
  }

  return <div className={styles.stack}>
    {tenders.map((row, index) => <fieldset className={formStyles.fields} disabled={busy} key={row.key}>
      <legend>{index + 1}. ödeme bileşeni</legend>
      <div className={formStyles.field}><label htmlFor={`method-${row.key}`}>Ödeme yöntemi</label>
        <select id={`method-${row.key}`} value={row.method} onChange={(event) => {
        const method = event.target.value as Method;
        update(row.key, { method, unit: method === "fx" ? "USD" : "TRY", bank: "", installments: 1 });
      }}>
        <option value="cash">TL nakit</option><option value="card">Kart / POS</option><option value="fx">Döviz</option>
      </select></div>
      {row.method === "fx" && <div className={formStyles.field}><label htmlFor={`unit-${row.key}`}>Döviz birimi</label>
        <select id={`unit-${row.key}`} value={row.unit}
          onChange={(event) => update(row.key, { unit: event.target.value })}><option>USD</option><option>EUR</option></select></div>}
      <label>{row.method === "card" ? "Kart tutarı (TL)" : `Ödeme miktarı (${row.unit === "TRY" ? "TL" : row.unit})`}
        <input inputMode="decimal" value={row.quantity} onChange={(event) => update(row.key, { quantity: event.target.value })} />
      </label>
      {row.method === "card" && <>
        <div className={formStyles.field}><label htmlFor={`bank-${row.key}`}>Banka/POS</label>
          <select id={`bank-${row.key}`} value={row.bank} onChange={(event) => update(row.key, { bank: event.target.value })}>
          <option value="">Banka/POS seçin</option>{banks.map((bank) => <option key={bank}>{bank}</option>)}
        </select></div>
        <label>Taksit sayısı<input type="number" min={1} max={36} value={row.installments || ""}
          onChange={(event) => update(row.key, { installments: Number(event.target.value) })} /></label>
        {!banks.length && <Link href="/panel/odemeler">POS komisyon kurallarını aç</Link>}
      </>}
      <button type="button" className={styles.secondaryButton} onClick={() => onChange(tenders.filter((item) => item.key !== row.key))}>
        Ödeme bileşenini çıkar
      </button>
    </fieldset>)}
    <button type="button" className={styles.secondaryButton} disabled={busy || tenders.length >= 30}
      onClick={() => onChange([...tenders, newTender()])}>Ödeme bileşeni ekle</button>
  </div>;
}

export function PaymentBreakdown({ payments, branchId, cashDayId }: {
  payments: PaymentLine[]; branchId?: string; cashDayId?: string;
}) {
  if (!payments.length) return null;

  return <ul className={styles.stack} aria-label="Ödeme bileşenleri">
    {payments.map((line, index) => <li key={line.id ?? index}>
      <strong>{labels[line.method]}</strong> · {decimalText(line.quantity, line.unit === "TRY" ? "TL" : line.unit)}
      {line.rate && <> · Kur {decimalText(line.rate, `TL / ${line.unit}`)} · {decimalText(line.amountTry, "TL")}</>}
      {line.observedAt && <><br />Kur zamanı {paymentDate.format(new Date(line.observedAt))}</>}
      {line.rule && line.commission && <><br />{line.rule.bank} · {line.installments} taksit ·
        Banka komisyonu {decimalText(line.commission, "TL")}
        {line.posResult === "approved" && <> · POS onaylandı · Kural sürümü {line.rule.revision}</>}
      </>}
      {branchId && cashDayId && line.movementId && <><br />
        <Link className={styles.recordLink} href={line.method === "fx"
          ? `/panel/odemeler?sube=${branchId}&hareket=${line.movementId}`
          : cashLink(branchId, cashDayId, line.movementId)}>Ödeme hareketi</Link>
      </>}
    </li>)}
  </ul>;
}
