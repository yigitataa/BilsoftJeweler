"use client";

import { useDraftState } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { freshnessLabels } from "../../price-display/price-presentation";
import { decimalText } from "../decimal-text";
import { decimalInput, paymentDate, paymentError, usePaymentApi, type DirectionalRate } from "../odemeler/payment-api";
import styles from "../panel.module.css";
import formStyles from "./accounts.module.css";

export type FineSource = { sourceId: string; balance: string };
type Gold = {
  permissions: { canWithdraw: boolean };
  lots: { status: string; remainingFineGrams: string; receipt: { id: string; customerName: string } }[];
};

function scaled(value: string, digits: number) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(digits, "0"));
}

function cashPreview(grams: string, rate: string) {
  const priceDigits = rate.split(".")[1]?.length ?? 0;
  const divisor = BigInt(10) ** BigInt(6 + priceDigits);
  const cents = (scaled(grams, 6) * scaled(rate, priceDigits) * BigInt(100) + divisor / BigInt(2)) / divisor;
  return decimalText(`${cents / BigInt(100)}.${String(cents % BigInt(100)).padStart(2, "0")}`, "TL");
}

export function FineSettlementForm({ partyId, sources, disabled, onSaved }: {
  partyId: string; sources: FineSource[]; disabled: boolean; onSaved: () => Promise<void>;
}) {
  const request = usePaymentApi();
  const scope = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const pending = useRef(false);
  const [method, setMethod] = useDraftState<"cash" | "gold">(`fine-settlement.method.${partyId}`, "cash",
    v => !!v && ["cash", "gold"].includes(v));
  const [rate, setRate] = useState<DirectionalRate>();
  const [gold, setGold] = useState<Gold>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ message: string; error: boolean }>();

  const [gramsInput, setGramsInput] = useDraftState(`fine-settlement.gramsInput.${partyId}`, "");
  const [lotId, setLotId] = useDraftState(`fine-settlement.lotId.${partyId}`, "");
  const [sourceId, setSourceId] = useDraftState(`fine-settlement.sourceId.${partyId}`, "");
  const selectedSource = sources.find(source => source.sourceId === sourceId) ?? sources[0];

  const hasSources = sources.length > 0;
  useEffect(() => {
    if (!hasSources) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    scope.current = controller;
    setLoading(true);
    void refresh(controller.signal);
    return () => controller.abort();

    async function refresh(signal: AbortSignal) {
      try {
        const [market, lots] = await Promise.all([
          request<{ prices: DirectionalRate[] }>("/market-prices", signal), request<Gold>("/gold", signal),
        ]);
        if (!signal.aborted) {
          setRate(market.prices.find((row) => row.symbol === "XAU_FINE_GRAM" && row.direction === "SELL"));
          setGold(lots);
        }
      } catch (error) {
        if (!signal.aborted) setNotice({ message: paymentError(error), error: true });
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
  }, [hasSources, request]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const signal = scope.current?.signal;
    if (!signal || pending.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const body = { partyId, method, sourceId: String(fields.get("source")), amount: decimalInput(fields.get("grams")),
      ...(method === "cash" ? { expectedRate: rate?.amount } : { lotId: String(fields.get("lot")) }) };
    const key = JSON.stringify(body);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    pending.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      await request("/payments/fine-settlements", signal, { ...body, requestId: attempt.current.id });
      if (signal.aborted) return;
      attempt.current = undefined;
      form.reset();
      setGramsInput("");
      setLotId("");
      setSourceId("");
      await onSaved();
      if (!signal.aborted) {
        setNotice({ message: "Has gram borcu ödemesi kaydedildi.", error: false });
        if (method === "gold") {
          const latest = await request<Gold>("/gold", signal).catch(() => undefined);
          if (!signal.aborted && latest) setGold(latest);
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        setNotice({ message: paymentError(error), error: true });
        const code = error instanceof Error ? error.message : "";
        if (["rate_changed", "rate_stale", "rate_unavailable", "insufficient_gold"].includes(code)) {
          const latest = method === "cash"
            ? await request<{ prices: DirectionalRate[] }>("/market-prices", signal).catch(() => undefined)
            : undefined;
          const lots = method === "gold" ? await request<Gold>("/gold", signal).catch(() => undefined) : undefined;
          if (!signal.aborted && latest) setRate(latest.prices.find((row) => row.symbol === "XAU_FINE_GRAM" && row.direction === "SELL"));
          if (!signal.aborted && lots) setGold(lots);
        }
      }
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  const lots = gold?.lots.filter((lot) => lot.status === "available") ?? [];
  const lot = lots.find(item => item.receipt.id === lotId);
  const grams = decimalInput(gramsInput);
  const validGrams = /^\d{1,12}(?:\.\d{1,6})?$/.test(grams) && scaled(grams, 6) > BigInt(0);
  const overDue = validGrams && selectedSource && scaled(grams, 6) > scaled(selectedSource.balance, 6);
  const overLot = validGrams && lot && scaled(grams, 6) > scaled(lot.remainingFineGrams, 6);
  return <form aria-label="Has gram borcu kapama" onSubmit={(event) => void submit(event)}>
    <fieldset disabled={disabled || busy || loading} className={formStyles.fields}>
      <legend>Has gram borcu kapama</legend>
      {notice && <PanelNotice guidance="Kaynak borcu, kapama yöntemini ve kalan has gram miktarını kontrol edin."
        occurrence={notice} role={notice.error ? "alert" : "status"} className={notice.error ? styles.error : undefined}>{notice.message}</PanelNotice>}
      {sources.length ? <>
        <div className={formStyles.field}><label htmlFor="fine-source">Kaynak has gram borcu</label><select id="fine-source" name="source" required value={selectedSource?.sourceId ?? ""} onChange={event => setSourceId(event.target.value)}>
          {sources.map((source) => <option key={source.sourceId} value={source.sourceId}>
            {decimalText(source.balance, "has g")} · {source.sourceId}
          </option>)}
        </select></div>
        <div className={formStyles.field}><label htmlFor="fine-method">Kapama yöntemi</label><select id="fine-method" value={method} onChange={(event) => setMethod(event.target.value === "gold" ? "gold" : "cash")}>
          <option value="cash">TL karşılığıyla ödeme</option>
          {gold?.permissions.canWithdraw && <option value="gold">Fiziksel altınla ödeme</option>}
        </select></div>
        <label>Kapatılacak has gram<input id="fine-grams" name="grams" required inputMode="decimal" value={gramsInput} onChange={event => setGramsInput(event.target.value)} /></label>
        <div className={formStyles.settlementSummary} aria-live="polite">
        {selectedSource && <p>Açık borç <strong>{decimalText(selectedSource.balance, "has g")}</strong></p>}
        {method === "cash" ? <><p>{rate?.status === "FRESH" && rate.amount && rate.observedAt
          ? `Şube has gram satış kuru ${decimalText(rate.amount, "TL / has g")} · ${paymentDate.format(new Date(rate.observedAt))}`
          : loading ? "Has gram kuru yükleniyor…" : rate ? freshnessLabels[rate.status] : "Güncel has gram kuru bulunamadı."}</p>
            {validGrams && rate?.status === "FRESH" && rate.amount &&
              <p>TL kasasından çıkış <strong>{cashPreview(grams, rate.amount)}</strong></p>}
            {gold && !gold.permissions.canWithdraw && <p className={styles.hint}>Fiziksel altın ödemesi için bu şubede altın çıkış yetkisi gerekir.</p>}
          </> : lots.length ? <div className={formStyles.field}><label htmlFor="fine-lot">Kaynak altın partisi</label><select id="fine-lot" name="lot" required value={lot ? lotId : ""} onChange={event => setLotId(event.target.value)}>
            <option value="" disabled>Altın partisi seçin</option>
            {lots.map((lot) => <option key={lot.receipt.id} value={lot.receipt.id}>
              {lot.receipt.customerName} · {decimalText(lot.remainingFineGrams, "has g")} · {lot.receipt.id}
            </option>)}
          </select>{lot && <p>Seçili partide kullanılabilir <strong>{decimalText(lot.remainingFineGrams, "has g")}</strong></p>}</div>
            : <Link href="/panel/altin">Altın kasasında kullanılabilir parti yok</Link>}
        {overDue && <PanelNotice className={styles.error} role="alert"
          guidance={`En fazla ${decimalText(selectedSource.balance, "has g")} girin.`}
          action={{ label: "Miktarı düzelt", run: () => document.getElementById("fine-grams")?.focus() }}>Miktar açık has gram borcunu aşıyor.</PanelNotice>}
        {overLot && method === "gold" && <PanelNotice className={styles.error} role="alert"
          guidance={`Miktarı ${decimalText(lot.remainingFineGrams, "has g")} veya altına indirin ya da başka bir parti seçin.`}
          action={{ label: "Parti seç", run: () => document.getElementById("fine-lot")?.focus() }}>Miktar seçili partideki kullanılabilir has gramı aşıyor.</PanelNotice>}
        </div>
        <button className={styles.primaryButton}
          disabled={method === "cash" ? rate?.status !== "FRESH" : !lots.length}>Has gram ödemesini kaydet</button>
      </> : <p>Açık has gram borcu bulunmuyor.</p>}
    </fieldset>
  </form>;
}
