import { useDraftState, DraftForm } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  groupPrices, sourceNames, unitNames, type Direction, type MarketPrice, type PrivateMarket,
} from "../../price-display/use-market-prices";
import { freshnessLabels, sourceTime } from "../../price-display/price-presentation";
import { decimalText } from "../decimal-text";
import { usePanelBranch } from "../panel-session";
import styles from "../panel.module.css";
import marketStyles from "./market-management.module.css";

type SelectionDraft = { symbols: string[]; version: number };

export function MarketManagement({ rows, management, endpoint, refresh }: {
  rows: ReturnType<typeof groupPrices>; management: PrivateMarket | null; endpoint: string; refresh: () => void;
}) {
  const { branch, expire } = usePanelBranch();
  const [selection, setSelection] = useDraftState<SelectionDraft | null>("market-management.selection", null,
    v => !!v && Number.isInteger(v.version) && Array.isArray(v.symbols) && v.symbols.every(x => typeof x === "string"));
  const [manual, setManual] = useDraftState<PrivateMarket["manualVersions"] | null>("market-management.manual", null,
    v => Array.isArray(v) && v.every(row => row && typeof row.symbol === "string" && Number.isInteger(row.version)));
  const [symbol, setSymbol] = useDraftState("market-management.symbol", "");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const manualForm = useRef<HTMLFormElement>(null);
  const request = useRef<AbortController | null>(null);
  const published = selection?.symbols ?? management?.publishedSymbols ?? [];
  const item = rows.find((row) => row.symbol === symbol);

  useEffect(() => () => request.current?.abort(), []);

  function toggle(symbol: string) {
    setSelection({
      version: selection?.version ?? management?.selectionVersion ?? 0,
      symbols: published.includes(symbol) ? published.filter((value) => value !== symbol) : [...published, symbol],
    });
  }

  async function write(action: "manual" | "selection", body: object) {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch(`${endpoint}/${action}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        expire();
      } else if (response.status === 409) {
        setFeedback({ error: true, text: "Sürüm değişti. Değişikliği iptal edip güncel fiyatlarla yeniden düzenleyin." });
        refresh();
      } else if (response.ok) {
        manualForm.current?.reset(); setManual(null);
        setSelection(null);
        refresh();
        setFeedback({ error: false, text: action === "manual" ? "Manuel fiyat kaydedildi." : "Yayın seçimi kaydedildi." });
      } else {
        setFeedback({ error: true, text: response.status === 400
          ? "Kalemi, yönü, tutarı, gerekçeyi ve geçerlilik süresini kontrol edin."
          : "Şube fiyatı kaydedilemedi. Yeniden deneyin." });
      }
    } catch {
      if (!controller.signal.aborted) setFeedback({ error: true, text: "Yanıt alınamadı. Güncel fiyatı kontrol edin." });
      if (!controller.signal.aborted) refresh();
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function saveManual(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!manual || !item || busy) return;
    const form = new FormData(event.currentTarget);
    const direction = form.get("direction") as Direction;
    const amount = String(form.get("amount")).trim().replace(",", ".");
    if (!/^\d{1,16}(\.\d{1,2})?$/.test(amount) || !/[1-9]/.test(amount)) {
      setFeedback({ error: true, text: "Pozitif tutarı en fazla iki ondalık haneyle girin." });
      return;
    }

    void write("manual", {
      symbol, direction, unit: item.unit, amount,
      reason: form.get("reason"), validForSeconds: Number(form.get("duration")),
      expectedVersion: manual.find((row) => row.symbol === symbol && row.direction === direction)?.version ?? 0,
    });
  }

  return (
    <section className={styles.ruleBoard} aria-labelledby="market-title">
      <h2 id="market-title">Kur kalemleri</h2>
      <div className={styles.tableArea} role="region" aria-label="Kur kalemleri tablosu" tabIndex={0}>
        <table className={marketStyles.table}>
          <thead><tr><th scope="col">Kalem</th><th scope="col">Alış</th><th scope="col">Satış</th>
            {management && <th scope="col">Kamu yayını</th>}</tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.symbol} data-symbol={row.symbol}>
                <th scope="row">{row.name}<small>{unitNames[row.unit]}</small></th>
                <td><Quote price={row.buy} /></td><td><Quote price={row.sell} /></td>
                {management && <td>{branch.canManagePriceRule ? (
                  <input type="checkbox" aria-label={`${row.name} kamu yayını`} checked={published.includes(row.symbol)}
                    disabled={busy || manual !== null} onChange={() => toggle(row.symbol)} />
                ) : management.publishedSymbols.includes(row.symbol) ? "Yayında" : "Gizli"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {management && branch.canManagePriceRule && (
        <div className={marketStyles.actions}>
          {selection ? (
            <>
              <button type="button" className={styles.primaryButton} disabled={busy}
                onClick={() => void write("selection", { symbols: selection.symbols, expectedVersion: selection.version })}>
                Yayın seçimini kaydet
              </button>
              <button type="button" className={styles.secondaryButton} disabled={busy}
                onClick={() => { setSelection(null); setFeedback(null); }}>Seçimi iptal et</button>
            </>
          ) : manual === null && (
            <button type="button" className={styles.primaryButton} onClick={() => {
              setSymbol(rows[0]?.symbol ?? "");
              setManual(management.manualVersions);
              setFeedback(null);
            }}>Manuel fiyat gir</button>
          )}
        </div>
      )}

      {manual !== null && (
        <DraftForm ref={manualForm} draftKey="market-management.manual" fields="direction amount duration reason" className={marketStyles.form} onSubmit={saveManual}>
          <div className={marketStyles.field}>
            <label htmlFor="manual-symbol">Kalem</label>
            <select id="manual-symbol" value={symbol} onChange={(event) => setSymbol(event.target.value)} disabled={busy}>
              {rows.map((row) => <option key={row.symbol} value={row.symbol}>{row.name}</option>)}
            </select>
          </div>
          <div className={marketStyles.field}>
            <label htmlFor="manual-direction">Yön</label>
            <select id="manual-direction" name="direction" disabled={busy}>
              <option value="BUY">Alış</option><option value="SELL">Satış</option>
            </select>
          </div>
          <div className={marketStyles.field}>
            <label htmlFor="manual-unit">Birim</label>
            <input id="manual-unit" value={item ? unitNames[item.unit] : ""} readOnly />
          </div>
          <div className={marketStyles.field}>
            <label htmlFor="manual-amount">Tutar</label>
            <input id="manual-amount" name="amount" inputMode="decimal" maxLength={19} required disabled={busy} />
          </div>
          <div className={marketStyles.field}>
            <label htmlFor="manual-duration">Geçerlilik (saniye)</label>
            <input id="manual-duration" type="number" name="duration" min={1} max={86400} required disabled={busy} />
          </div>
          <div className={`${marketStyles.field} ${marketStyles.reason}`}>
            <label htmlFor="manual-reason">Gerekçe</label>
            <textarea id="manual-reason" name="reason" maxLength={500} required disabled={busy} />
          </div>
          <div className={marketStyles.actions}>
            <button type="submit" className={styles.primaryButton} disabled={busy}>Manuel fiyatı kaydet</button>
            <button type="button" className={styles.secondaryButton} disabled={busy}
              onClick={() => { manualForm.current?.reset(); setManual(null); setFeedback(null); }}>Manuel girişi iptal et</button>
          </div>
        </DraftForm>
      )}
      {feedback && <PanelNotice guidance="Kur kalemlerinden ilgili ürünü seçip alış ve satış yönünü kontrol edin."
        className={feedback.error ? styles.error : styles.hint}
        occurrence={feedback} role={feedback.error ? "alert" : "status"}>{feedback.text}</PanelNotice>}
    </section>
  );
}

function Quote({ price }: { price?: MarketPrice }) {
  const status = price?.status ?? "UNAVAILABLE";
  return (
    <div className={styles.priceStatus} data-state={status} data-direction={price?.direction}>
      <b>{price?.amount ? decimalText(price.amount, "") : "—"}</b>
      <strong>{status}</strong><small>{freshnessLabels[status]}</small>
      {price?.source && <small>{sourceNames[price.source]}</small>}
      {price?.observedAt && <small><time dateTime={price.observedAt}>
        {sourceTime.format(new Date(price.observedAt))} TSİ
      </time></small>}
      {price?.sourceKind === "MANUAL" && price.freshUntil && (
        <small>Geçerlilik sonu {sourceTime.format(new Date(price.freshUntil))} TSİ</small>
      )}
      {price?.prerequisite && <small>{price.prerequisite}</small>}
    </div>
  );
}
