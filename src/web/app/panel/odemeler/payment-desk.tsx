"use client";

import { useDraftState, DraftForm } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { freshnessLabels } from "../../price-display/price-presentation";
import { decimalText } from "../decimal-text";
import { usePanelBranch } from "../panel-session";
import { branchValue, cashLink, recordId, saleLink, type PanelQuery } from "../record-links";
import styles from "../panel.module.css";
import formStyles from "../cari/accounts.module.css";
import payment from "./payment-desk.module.css";
import { decimalInput, paymentDate, paymentError, usePaymentApi, type DirectionalRate, type PaymentSettings } from "./payment-api";

const directions = {
  buy: "Mağaza müşteriden döviz alır", sell: "Mağaza müşteriye döviz satar",
  sale: "Satışta döviz tahsilatı", refund: "Satışta döviz iadesi",
};

type CurrencyMovement = {
  id: string; kind: keyof typeof directions; unit: string; quantity: string; amountTry: string; rate: string;
  observedAt: string; rateSource: string; occurredAt: string; saleId: string | null; dayId: string;
};
type Currency = { canExchange: boolean; balances: Record<"USD" | "EUR", string>; movements: CurrencyMovement[]; rates: DirectionalRate[] };

export function PaymentDesk({ query }: { query: PanelQuery }) {
  const { branch } = usePanelBranch();
  return <Desk key={branch.id} focusId={branchValue(query, branch.id, "hareket", recordId)} />;
}

function Desk({ focusId }: { focusId?: string }) {
  const { branch } = usePanelBranch();
  const request = usePaymentApi();
  const controller = useRef<AbortController | null>(null);
  const exchangeAttempt = useRef<{ body: string; id: string } | null>(null);
  const [currency, setCurrency] = useState<Currency>();
  const [settings, setSettings] = useState<PaymentSettings>();
  const [unit, setUnit] = useDraftState<"USD" | "EUR">("payment-desk.unit", "USD",
    v => !!v && ["USD", "EUR"].includes(v));
  const [direction, setDirection] = useDraftState<"buy" | "sell">("payment-desk.direction", "buy",
    v => !!v && ["buy", "sell"].includes(v));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string; kind?: "currency" | "pos-rules" }>();

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const [currencies, pos] = await Promise.all([
        request<Currency>("/payments/currency", signal), request<PaymentSettings>("/payments/pos-rules", signal),
      ]);
      if (!signal.aborted) {
        setCurrency(currencies);
        setSettings(pos);
      }
    } catch (error) {
      if (!signal.aborted) setNotice({ error: true, text: paymentError(error) });
    }
  }, [request]);

  useEffect(() => {
    const scope = new AbortController();
    controller.current = scope;
    void load(scope.signal);
    return () => scope.abort();
  }, [load]);

  const rate = currency?.rates.find((row) => row.symbol === `${unit}_TRY` && row.direction === (direction === "buy" ? "BUY" : "SELL"));
  async function save(event: FormEvent<HTMLFormElement>, kind: "currency" | "pos-rules") {
    event.preventDefault();
    const signal = controller.current?.signal;
    if (!signal || busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    let body: object;
    if (kind === "currency") {
      if (!rate?.amount || rate.status !== "FRESH") return;
      const trade = { unit, direction, quantity: decimalInput(fields.get("quantity")), expectedRate: rate.amount };
      const key = JSON.stringify(trade);
      if (exchangeAttempt.current?.body !== key) exchangeAttempt.current = { body: key, id: crypto.randomUUID() };
      body = { ...trade, requestId: exchangeAttempt.current.id };
    } else {
      const bank = String(fields.get("bank") ?? "").trim().normalize();
      const minInstallments = Number(fields.get("min"));
      const maxInstallments = Number(fields.get("max"));
      const previous = settings?.rules.find((rule) =>
        rule.bank === bank && rule.minInstallments === minInstallments && rule.maxInstallments === maxInstallments);
      body = { bank, minInstallments, maxInstallments, percent: decimalInput(fields.get("percent")), expectedRevision: previous?.revision ?? 0 };
    }

    setBusy(true);
    setNotice(undefined);
    try {
      await request(`/payments/${kind}`, signal, body);
      if (signal.aborted) return;
      exchangeAttempt.current = null;
      form.reset();
      setNotice({ kind, error: false, text: kind === "currency" ? "Döviz işlemi kaydedildi." : "POS komisyon kuralı kaydedildi." });
      await load(signal);
    } catch (error) {
      if (!signal.aborted) {
        setNotice({ kind, error: true, text: paymentError(error) });
        if (error instanceof Error && ["rate_changed", "rate_stale", "rate_unavailable", "rule_changed"].includes(error.message)) {
          await load(signal);
        }
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function feedback(kind?: "currency" | "pos-rules") {
    return notice && notice.kind === kind &&
      <PanelNotice guidance={kind === "pos-rules" ? "Bankayı ve taksit aralığını mevcut kurallarla karşılaştırın." :
        "Döviz kasasını yenileyip son hareketleri kontrol edin. Kayıt oluşmuşsa tekrar göndermeyin."}
        occurrence={notice} role={notice.error ? "alert" : "status"} className={notice.error ? styles.error : undefined}>{notice.text}</PanelNotice>;
  }

  return <div className={styles.stack}>
    {feedback()}
    <section className={styles.surface} aria-labelledby="currency-title">
      <header className={styles.sectionBar}>
        <h2 id="currency-title">Döviz kasası</h2>
        <button className={styles.secondaryButton} disabled={busy} onClick={() => controller.current && void load(controller.current.signal)}>Yenile</button>
      </header>
      <div className={formStyles.body}>
        {currency ? <>
          <dl className={payment.balances}>
            <div><dt>USD bakiye</dt><dd>{decimalText(currency.balances.USD, "USD")}</dd></div>
            <div><dt>EUR bakiye</dt><dd>{decimalText(currency.balances.EUR, "EUR")}</dd></div>
          </dl>
          {currency.canExchange && <DraftForm draftKey="payment-desk.fx" fields="quantity" onSubmit={(event) => void save(event, "currency")}>
            <fieldset disabled={busy} className={`${formStyles.fields} ${payment.fields}`}>
              <legend>Döviz alım ve satımı</legend>
              <div className={payment.direction}>
              <div className={formStyles.field}><label htmlFor="fx-direction">İşlem yönü</label><select id="fx-direction" value={direction} onChange={(event) => setDirection(event.target.value === "sell" ? "sell" : "buy")}>
                <option value="buy">{directions.buy}</option><option value="sell">{directions.sell}</option>
              </select></div>
              <div className={formStyles.field}><label htmlFor="fx-unit">Döviz</label><select id="fx-unit" value={unit} onChange={(event) => setUnit(event.target.value === "EUR" ? "EUR" : "USD")}>
                <option>USD</option><option>EUR</option>
              </select></div>
              </div>
              <label>Döviz miktarı<input name="quantity" aria-describedby="fx-quantity-unit" inputMode="decimal" required /></label>
              <span className={payment.detail} id="fx-quantity-unit">Birim {unit}</span>
              <div id="fx-rate" className={payment.rate} aria-live="polite">{rate?.status === "FRESH" && rate.amount && rate.observedAt
                ? <dl>
                  <div><dt>Kur</dt><dd>{decimalText(rate.amount, `TL / ${unit}`)}</dd></div>
                  <div><dt>Kaynak</dt><dd>{rate.source ?? "Şube kuru"}</dd></div>
                  <div><dt>Kur zamanı</dt><dd><time dateTime={rate.observedAt}>{paymentDate.format(new Date(rate.observedAt))}</time></dd></div>
                </dl>
                : <PanelNotice key={unit + direction} className={payment.warning}
                    guidance="Kuru yenileyin. Alış veya satış tutarı göründüğünde miktarı kontrol edip işlemi kaydedin."
                    action={{ label: "Kuru yenile", run: () => {
                      if (controller.current) void load(controller.current.signal);
                    } }} role="alert">{rate ? freshnessLabels[rate.status] : paymentError(new Error("rate_unavailable"))}</PanelNotice>}</div>
              <button className={styles.primaryButton} aria-describedby="fx-rate" disabled={rate?.status !== "FRESH"}>Döviz işlemini kaydet</button>
              {feedback("currency")}
            </fieldset>
          </DraftForm>}
          <div className={styles.tableArea} role="region" aria-label="Döviz hareketleri tablosu" tabIndex={0}>
            <table className={`${styles.table} ${payment.history}`} aria-label="Son 100 döviz hareketi">
              <thead><tr><th>İşlem</th><th className={styles.numeric}>Döviz</th><th className={styles.numeric}>TL karşılığı</th><th>Kur ve kaynak zamanı</th><th>Referans</th></tr></thead>
              <tbody>{currency.movements.length ? currency.movements.map((move) =>
                <tr key={move.id} className={move.id === focusId ? styles.recordTarget : undefined}>
                  <th scope="row">{directions[move.kind]}</th>
                  <td className={styles.numeric}>{move.kind === "buy" || move.kind === "sale" ? "+" : "−"}{decimalText(move.quantity, move.unit)}</td>
                  <td className={styles.numeric}>{decimalText(move.amountTry, "TL")}</td>
                  <td>{decimalText(move.rate, `TL / ${move.unit}`)}<span className={payment.detail}>{move.rateSource} · <time dateTime={move.observedAt}>{paymentDate.format(new Date(move.observedAt))}</time></span></td>
                  <td><Link href={move.saleId ? saleLink(branch.id, move.saleId) : cashLink(branch.id, move.dayId, move.id)}>
                    <code>{move.saleId ?? move.id}</code></Link></td>
                </tr>) : <tr><td colSpan={5}>Döviz hareketi bulunamadı.</td></tr>}</tbody>
            </table>
          </div>
        </> : !notice && <p role="status">Döviz kasası yükleniyor…</p>}
      </div>
    </section>
    {settings && <section className={styles.surface} aria-labelledby="pos-title">
      <header className={styles.sectionBar}><h2 id="pos-title">POS komisyon kuralları</h2></header>
      <div className={formStyles.body}>
        {settings.canManagePos && <DraftForm draftKey="payment-desk.pos" fields="bank min max percent" onSubmit={(event) => void save(event, "pos-rules")}>
          <fieldset disabled={busy} className={`${formStyles.fields} ${payment.fields}`}>
            <legend>Banka/POS kuralı</legend>
            <label>Banka/POS adı<input name="bank" required maxLength={100} /></label>
            <div className={formStyles.formRow}><label>En az taksit<input type="number" min={1} max={36} name="min" required /></label>
            <label>En çok taksit<input type="number" min={1} max={36} name="max" required /></label></div>
            <label>Komisyon (%)<input name="percent" inputMode="decimal" required /></label>
            <button className={styles.primaryButton}>Komisyon kuralını kaydet</button>
            {feedback("pos-rules")}
          </fieldset>
        </DraftForm>}
        <div className={styles.tableArea} role="region" aria-label="POS kuralları tablosu" tabIndex={0}>
        <table className={styles.table} aria-label="POS kuralları">
          <thead><tr><th>Banka/POS</th><th className={styles.numeric}>Taksit aralığı</th><th className={styles.numeric}>Komisyon</th><th className={styles.numeric}>Sürüm</th></tr></thead>
          <tbody>{settings.rules.length ? settings.rules.map((rule) => <tr key={rule.id}>
            <th scope="row">{rule.bank}</th><td className={styles.numeric}>{rule.minInstallments}–{rule.maxInstallments}</td>
            <td className={styles.numeric}>{decimalText(rule.percent, "%")}</td><td className={styles.numeric}>{rule.revision}</td>
          </tr>) : <tr><td colSpan={4}>Komisyon kuralı bulunamadı.</td></tr>}</tbody>
        </table>
        </div>
      </div>
    </section>}
  </div>;
}
