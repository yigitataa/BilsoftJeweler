"use client";

import { useState } from "react";
import { formatLira, parseCountedCents, previewCashMovements } from "../preview-data";
import styles from "../panel.module.css";

const expected = previewCashMovements.reduce((sum, movement) => sum + movement.cents, 0);

export function CashPreview() {
  const [input, setInput] = useState("1990,00");
  const counted = parseCountedCents(input);
  const difference = counted === null ? null : counted - expected;
  const invalid = input.trim() !== "" && counted === null;

  return (
    <div className={styles.stack}>
      <section className={styles.cashMetrics} aria-label="Nakit mutabakatı">
        <dl>
          <div><dt>Beklenen</dt><dd>{formatLira(expected)}</dd></div>
          <div><dt>Sayılan</dt><dd>{counted === null ? "—" : formatLira(counted)}</dd></div>
          <div>
            <dt>Fark</dt>
            <dd data-difference={difference === null ? undefined : Math.sign(difference)}
              aria-live="polite">
              {difference === null ? "—" : `${difference > 0 ? "+" : ""}${formatLira(difference)}`}
            </dd>
          </div>
        </dl>
      </section>

      <div className={styles.saleGrid}>
        <section className={styles.surface} aria-labelledby="movements-title">
          <header className={styles.sectionBar}><h2 id="movements-title">Örnek kasa hareketleri</h2></header>
          <table className={styles.table} aria-labelledby="movements-title">
            <thead><tr><th scope="col">Hareket</th><th scope="col" className={styles.numeric}>Tutar</th></tr></thead>
            <tbody>
              {previewCashMovements.map(({ label, cents }) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td className={styles.numeric}>{formatLira(cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className={styles.surface} aria-labelledby="count-title">
          <header className={styles.sectionBar}><h2 id="count-title">Nakit sayımı</h2></header>
          <div className={styles.payment}>
            <label htmlFor="cash-count">Sayılan nakit (TL)</label>
            <input id="cash-count" value={input} inputMode="decimal" autoComplete="off"
              aria-invalid={invalid} aria-describedby={invalid ? "count-hint count-error" : "count-hint"}
              onChange={(event) => setInput(event.target.value)} />
            <p className={styles.hint} id="count-hint">Örneğin 1990,00. Sayım bu ekranda kalır.</p>
            {invalid && (
              <p className={styles.error} id="count-error" role="alert">
                Binlik ayırıcı kullanmadan en fazla 7 tam ve 2 ondalık basamak girin.
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
