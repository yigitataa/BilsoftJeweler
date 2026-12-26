"use client";

import { useDraftState } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { usePanelBranch } from "../panel-session";
import styles from "../panel.module.css";
import market from "./market-management.module.css";

type Rule = { ruleVersion: string; spread: string };
type Mode = "ready" | "changed" | "confirm";

const noRate = "Taze kur yok. Makas kaydedilemedi.";
const connectionError = "Makas kuralı hizmetine ulaşılamadı. Tekrar deneyin.";
const missingRule = "Bu şubenin makas kuralı bulunamadı veya erişiminiz değişti.";

// Shift the decimal point without rounding the on-screen percentage or the API decimal.
function shiftDecimal(value: string, shift: number): string | null {
  const parts = /^([+-]?)(\d*)(?:[.,](\d*))?$/.exec(value);
  if (!parts || !(parts[2] || parts[3])) return null;
  const [, sign, integer, fraction = ""] = parts;
  const digits = integer + fraction;
  const split = integer.length + shift;
  const whole = (split <= 0 ? "" : digits.slice(0, split).padEnd(split, "0")).replace(/^0+/, "") || "0";
  const tail = (split < 0 ? "0".repeat(-split) + digits : digits.slice(split)).replace(/0+$/, "");
  return `${sign === "-" && (whole !== "0" || tail) ? "-" : ""}${whole}${tail ? "." + tail : ""}`;
}

export function PriceRule({ onSaved }: { onSaved: () => void }) {
  const { branch, expire, refreshSession } = usePanelBranch();
  const [rule, setRule] = useState<Rule | null>(null);
  const [edit, setEdit] = useDraftState<{ version: string; text: string } | undefined>("price.spread", undefined,
    v => typeof v?.version === "string" && typeof v.text === "string");
  const [original, setOriginal] = useState("");
  const draft = edit?.text ?? original;
  const [restoredVersion] = useState(edit?.version);
  const [busy, setBusy] = useState(true);
  const [mode, setMode] = useState<Mode>("ready");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const url = `/api/panel/branches/${branch.id}/price-rule`;

  const readRule = useCallback(async (signal: AbortSignal, keepDraft: boolean) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, {
        cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (signal.aborted) return;
      if (response.status === 401) {
        expire();
        return;
      }
      if (response.status === 404) {
        setRule(null);
        setError(missingRule);
        refreshSession();
        return;
      }
      if (!response.ok) throw new Error("Rule unavailable");
      const latest = await response.json() as Rule;
      if (signal.aborted) return;
      const percentage = shiftDecimal(latest.spread, 2);
      if (!percentage || !/^[1-9]\d*$/.test(latest.ruleVersion)) throw new Error("Invalid rule");
      setRule(latest);
      if (!keepDraft && restoredVersion && restoredVersion !== latest.ruleVersion) {
        setMode("changed");
        setError("Kural başka bir oturumda güncellendi. Girdiğiniz makas korundu.");
      } else if (keepDraft) {
        setMode("confirm");
        setMessage("Güncel kural yüklendi. Girdiğiniz makası uygulamak için yeniden onaylayın.");
      } else {
        setOriginal(percentage.replace(".", ","));
      }
    } catch {
      if (!signal.aborted) setError(connectionError);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }, [url, expire, refreshSession, restoredVersion]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void readRule(controller.signal, false);
    return () => controller.abort();
  }, [readRule]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const signal = lifetime.current?.signal;
    if (!signal || !rule || busy || mode === "changed" || !branch.canManagePriceRule) return;
    setAttempt(value => value + 1);
    const spread = shiftDecimal(draft.trim(), -2);
    if (!spread || (spread.startsWith("-") && !spread.startsWith("-0.")) ||
      (spread.split(".")[1]?.length ?? 0) > 28 || spread.replace(/[-.]/g, "").replace(/^0+/, "").length > 29) {
      setError("Yüzde olarak -100’den büyük bir makas girin.");
      return;
    }

    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(url, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: `{"expectedVersion":${rule.ruleVersion},"spread":${spread}}`,
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (signal.aborted) return;
      if (response.status === 401) {
        expire();
      } else if (response.status === 404) {
        setRule(null);
        setError(missingRule);
        refreshSession();
      } else if (response.status === 409) {
        setMode("changed");
        setError("Kural başka bir oturumda güncellendi. Girdiğiniz makas korundu.");
      } else if (response.status === 422) {
        const result = await response.json();
        if (signal.aborted) return;
        setError(result.status === "no_fresh_rate"
          ? noRate
          : "Bu makasla geçerli bir satış fiyatı hesaplanamadı.");
      } else if (response.status === 400) {
        setError("Makas değeri geçersiz.");
      } else if (response.ok) {
        const result = await response.json();
        if (signal.aborted) return;
        setOriginal(draft);
        setEdit(undefined);
        setRule({ ruleVersion: result.ruleVersion, spread });
        setMode("ready");
        setMessage(result.status === "unchanged" ? `Makas zaten güncel. Kural sürümü ${result.ruleVersion}.` :
          `Makas kaydedildi. Kural sürümü ${result.ruleVersion}.`);
        onSaved();
      } else {
        throw new Error("Save unavailable");
      }
    } catch {
      if (!signal.aborted) setError(connectionError);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function nextStep() {
    if (error === noRate) return {
      guidance: "Has Gram Altın satış kuru güncellenince makası tekrar kaydedin. Girdiğiniz değer korunuyor.",
      action: { label: "Satış kurunu kontrol et", run: () => {
        onSaved();
        document.getElementById("quote-title")?.focus();
      } },
    };
    if (mode === "changed" || error === connectionError || !rule) return {
      guidance: "Şubenin son makasını yükleyin. Yeni değerle karşılaştırdıktan sonra değişikliği onaylayın.",
      action: { label: "Kuralı kontrol et", run: () => {
        if (lifetime.current) void readRule(lifetime.current.signal, Boolean(rule));
      } },
    };
    return {
      guidance: "Yeni makas alanındaki yüzdeyi düzeltip tekrar kaydedin.",
      action: { label: "Makası düzelt", run: () => document.getElementById("spread")?.focus() },
    };
  }

  return (
    <section className={styles.ruleBoard} aria-labelledby="rule-title" aria-busy={busy}>
      <h2 id="rule-title">Şube makası</h2>
      {busy && !rule && <p role="status">Kural yükleniyor…</p>}
      {rule && (
        <>
          <dl className={styles.ledger}>
            <div><dt>Geçerli makas</dt><dd data-testid="current-spread">%{shiftDecimal(rule.spread, 2)?.replace(".", ",")}</dd></div>
            <div><dt>Kural sürümü</dt><dd data-testid="rule-version">{rule.ruleVersion}</dd></div>
          </dl>
          {branch.canManagePriceRule ? (
            <form className={`${styles.ruleForm} ${market.ruleForm}`} onSubmit={save}>
              <div className={styles.spreadField}>
                <label htmlFor="spread">Yeni makas (%)</label>
                <input id="spread" inputMode="decimal" maxLength={35} value={draft} disabled={busy} aria-describedby={error || message ? "rule-feedback" : undefined}
                  onChange={(event) => setEdit({ version: rule.ruleVersion, text: event.target.value })} />
              </div>
              {mode === "changed" ? (
                <button className={styles.secondaryButton} type="button" disabled={busy}
                  onClick={() => { if (lifetime.current) void readRule(lifetime.current.signal, true); }}>
                  Güncel kuralı yükle
                </button>
              ) : (
                <button className={styles.primaryButton} type="submit" disabled={busy}>
                  {mode === "confirm" ? "Onayla ve kaydet" : "Makası kaydet"}
                </button>
              )}
            </form>
          ) : <p className={styles.hint}>Bu şubede makas kuralını görüntüleyebilirsiniz.</p>}
        </>
      )}
      {error && <PanelNotice occurrence={attempt} {...nextStep()} id="rule-feedback" className={market.ruleError} role="alert">{error}</PanelNotice>}
      {!error && message && <p id="rule-feedback" className={market.ruleMessage} role="status">{message}</p>}
      {!rule && !busy && (
        <button className={styles.secondaryButton} type="button"
          onClick={() => { if (lifetime.current) void readRule(lifetime.current.signal, mode !== "ready"); }}>
          Kuralı tekrar yükle
        </button>
      )}
    </section>
  );
}
