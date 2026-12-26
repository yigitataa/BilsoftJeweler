"use client";

import { useDraftState, DraftForm } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { usePanelBranch } from "../panel-session";
import { workshopLink, branchValue, recordId, type PanelQuery } from "../record-links";
import panel from "../panel.module.css";
import styles from "./cash.module.css";

type Permissions = { canOpen: boolean; canWriteMovement: boolean; canClose: boolean };
type Movement = {
  id: string; branchId: number; dayId: string; businessDate: string; kind: string; amount: string;
  reason: string; reference: string; actorSubject: string; occurredAt: string;
};
type RegisterDay = {
  id: string; businessDate: string; openingAmount: string; expectedCash: string; cardTotal: string;
  closedAt: string | null; countedCash: string | null; movements: Movement[];
  reopenCount: number; reopenings: Reopening[];
};
type Reopening = {
  sequence: number; closedAt: string; closedBy: string; countedCash: string;
  expectedCash: string; cardTotal: string; reopenedAt: string; reopenedBy: string;
};
type Snapshot = { businessDate: string; permissions: Permissions; day: RegisterDay | null };
type Reconciliation = { expectedCash: string; countedCash: string; difference: string };
type Problem = { status?: string; businessDate?: string; reconciliation?: Reconciliation; confirmation?: string };
type PendingClosure = { dayId: string; reopenCount: number; totals: Reconciliation; confirmation: string };
type Notice = { text: string; error?: boolean };
type Action = "open" | "movement" | "close" | "reopen";

const manualKinds = {
  cash_in: "Nakit girişi", cash_out: "Nakit çıkışı", expense: "Gider", card_in: "Kart/POS tahsilatı",
};
const kindLabels: Record<string, string> = {
  ...manualKinds, sale_cash: "Nakit satış", sale_card: "Kartla satış", refund_cash: "Nakit iade", refund_card: "Kart iadesi",
  repair_fee: "Tamir tahsilatı", order_deposit: "Özel sipariş kaporası",
  order_balance: "Özel sipariş kalan tahsilatı", order_deposit_refund: "Kapora iadesi",
  purchase_cash: "Peşin tedarikçi alımı", supplier_payment: "Tedarikçi ödemesi", customer_collection: "Müşteri tahsilatı",
  fx_buy: "Mağaza müşteriden döviz aldı", fx_sell: "Mağaza müşteriye döviz sattı", fine_payment: "Has gram borcu TL ödemesi",
  gold_purchase: "Hurda altın alımı", exchange_cash_in: "Takas farkı tahsilatı", exchange_cash_out: "Takas farkı ödemesi",
  exchange_reverse_in: "Takas iadesi nakit girişi", exchange_reverse_out: "Takas iadesi nakit çıkışı",
};
const businessTime = new Intl.DateTimeFormat("tr-TR", {
  timeZone: "Europe/Istanbul", dateStyle: "short", timeStyle: "short",
});
const integers = new Intl.NumberFormat("tr-TR");
const zero = BigInt(0);
const centsPerLira = BigInt(100);

function localDate(date: string) {
  return date.split("-").reverse().join(".");
}

function toCents(text: string): bigint {
  const [whole, decimal] = text.replace(/^-/, "").split(".");
  const amount = BigInt(whole) * centsPerLira + BigInt((decimal ?? "").padEnd(2, "0"));
  return text.startsWith("-") ? -amount : amount;
}

function formatCents(minor: bigint, showPositive = false) {
  const sign = minor < zero ? "−" : showPositive && minor > zero ? "+" : "";
  const absolute = minor < zero ? -minor : minor;
  return `${sign}${integers.format(absolute / centsPerLira)},${String(absolute % centsPerLira).padStart(2, "0")} TL`;
}

function money(text: string) {
  return formatCents(toCents(text));
}

function inputAmount(value: string, maxInteger: number, allowZero: boolean) {
  const amount = value.trim().replace(",", ".");
  const match = /^(\d+)(?:\.\d{1,2})?$/.exec(amount);
  return match && match[1].length <= maxInteger && (allowZero || toCents(amount) > zero) ? amount : null;
}

function messageFor(status: number, problem: Problem) {
  switch (problem.status) {
    case "previous_day_open":
      return `${problem.businessDate ? localDate(problem.businessDate) + " tarihli" : "Önceki"} kasa açık. Önce bu günü kapatın.`;
    case "day_already_exists": return "Bu iş günü için kasa zaten açılmış.";
    case "cash_closed": return "Bu kasa günü kapatılmış.";
    case "cash_changed": return "Kasa durumu değişti. Güncel kasa kaydını kontrol edin.";
    case "reopen_day_mismatch": return "Yalnızca bugünün kasası yeniden açılabilir.";
    case "movement_conflict": return "Bu hareket kimliği farklı bilgilerle kullanılmış. Kayıtları kontrol edin.";
    case "count_mismatch": {
      const count = problem.reconciliation;
      return count
        ? `Kasa açık kaldı. Beklenen ${money(count.expectedCash)}, sayılan ${money(count.countedCash)}, fark ${formatCents(toCents(count.difference), true)}.`
        : "Sayım farkı sıfır olmadığı için kasa açık kaldı.";
    }
  }
  if (status === 403) return "Bu kasa işlemi için şube yetkiniz yok.";
  if (status === 404) return "Kasa günü bulunamadı veya şube erişiminiz değişti.";
  if (status === 400) return "Tutarı, gerekçeyi ve girdi alanlarını kontrol edin.";
  return "Kasa hizmetine ulaşılamadı. Tekrar deneyin.";
}

export function CashRegister({ query }: { query: PanelQuery }) {
  const { branch } = usePanelBranch();
  const dayId = branchValue(query, branch.id, "gun", recordId);
  const movementId = dayId ? branchValue(query, branch.id, "hareket", recordId) : undefined;
  return <CashDesk dayId={dayId} movementId={movementId} key={`${dayId ?? ""}/${movementId ?? ""}`} />;
}

function CashDesk({ dayId, movementId }: { dayId?: string; movementId?: string }) {
  const { branch, expire, refreshSession } = usePanelBranch();
  const base = `/api/panel/branches/${branch.id}/cash`;
  const lifetime = useRef<AbortController | null>(null);
  const readNumber = useRef(0);
  const movementAttempt = useRef<{ key: string; requestId: string } | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loadState, setLoadState] = useState<"loading" | "ready" | "denied" | "error">("loading");
  const [active, setActive] = useState<Action>();
  const [notice, setNotice] = useState<Notice>();
  const [count, setCount] = useDraftState(`cash-register.count.${snapshot?.day?.id}`, "");
  const [pendingClosure, setPendingClosure] = useState<PendingClosure>();
  const confirmationDialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const showConfirmation = Boolean(pendingClosure) && loadState === "ready";
  const selectedRow = useRef<HTMLTableRowElement>(null);
  const selectedMovement = snapshot?.day?.movements.find(({ id }) => id === movementId);

  useEffect(() => {
    const dialog = confirmationDialog.current;
    if (showConfirmation && !active && dialog && !dialog.open) dialog.showModal();
    if (!showConfirmation && dialog?.open) dialog.close();
  }, [active, showConfirmation]);

  useEffect(() => {
    if (selectedMovement?.id) selectedRow.current?.focus();
  }, [selectedMovement?.id]);

  const load = useCallback(async (signal: AbortSignal, showLoading = false) => {
    const request = ++readNumber.current;
    if (showLoading) setLoadState("loading");
    try {
      const response = await fetch(dayId ? `${base}/${dayId}` : base, { cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
      if (signal.aborted || request !== readNumber.current) return;
      if (response.status === 401) return expire();
      if (response.status === 403 || response.status === 404) {
        setSnapshot(undefined);
        setLoadState("denied");
        refreshSession();
        return;
      }
      if (!response.ok) throw new Error("Cash register unavailable");
      const data: Snapshot = await response.json();
      if (signal.aborted || request !== readNumber.current) return;
      setSnapshot(data);
      setLoadState("ready");
    } catch {
      if (!signal.aborted && request === readNumber.current) setLoadState("error");
    }
  }, [base, dayId, expire, refreshSession]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal, true);
    const timer = window.setInterval(() => { if (!document.hidden) void load(controller.signal); }, 30_000);
    const refresh = () => { if (!document.hidden) void load(controller.signal); };
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  const day = snapshot?.day;
  const previous = Boolean(day && snapshot && !day.closedAt && day.businessDate !== snapshot.businessDate);
  const validCount = inputAmount(count, 20, true);
  const counted = day?.countedCash ?? validCount;
  const difference = day && counted !== null ? toCents(counted) - toCents(day.expectedCash) : null;
  const invalidCount = count.trim() !== "" && validCount === null;

  async function write(action: Action, path: string, body: object, success: string,
    onProblem?: (problem: Problem) => void) {
    const signal = lifetime.current?.signal;
    if (!signal || active) return false;
    setActive(action);
    setNotice(undefined);
    try {
      const response = await fetch(base + path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (signal.aborted) return false;
      if (response.status === 401) {
        expire();
        return false;
      }
      if (!response.ok) {
        const problem: Problem = await response.json().catch(() => ({}));
        if (signal.aborted) return false;
        onProblem?.(problem);
        setNotice({ text: messageFor(response.status, problem), error: true });
        if (response.status === 409) await load(signal);
        return false;
      }
      setNotice({ text: success });
      await load(signal);
      return !signal.aborted;
    } catch {
      if (!signal.aborted) {
        onProblem?.({});
        setNotice({ text: messageFor(503, {}), error: true });
      }
      return false;
    } finally {
      if (!signal.aborted) setActive(undefined);
    }
  }

  async function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const amount = inputAmount(String(form.get("opening") ?? ""), 12, true);
    if (amount === null) {
      setNotice({ text: "Açılış tutarı sıfır veya daha büyük ve en çok iki ondalıklı olmalı.", error: true });
      return;
    }
    if (await write("open", "/open", { openingAmount: amount }, "Kasa açıldı.")) { element.reset(); setCount(""); }
  }

  async function move(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!day) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const amount = inputAmount(String(form.get("amount") ?? ""), 12, false);
    if (!amount) {
      setNotice({ text: "Hareket tutarı sıfırdan büyük ve en çok iki ondalıklı olmalı.", error: true });
      return;
    }
    const body = { kind: form.get("kind"), amount,
      reason: String(form.get("reason") ?? "").trim(), reference: String(form.get("reference") ?? "").trim() };
    const key = JSON.stringify([day.id, body]);
    if (movementAttempt.current?.key !== key) movementAttempt.current = { key, requestId: crypto.randomUUID() };
    if (await write("movement", `/${day.id}/movements`,
      { ...body, requestId: movementAttempt.current.requestId }, "Hareket kaydedildi.")) {
      movementAttempt.current = null;
      formElement.reset();
    }
  }

  async function close(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!day || validCount === null) return;
    await finishClose(day.id, day.reopenCount, validCount);
  }

  async function finishClose(id: string, reopenCount: number, countedCash: string, confirmation?: string) {
    const saved = await write("close", `/${id}/close`, { countedCash, reopenCount, confirmation },
      "Kasa günü kapatıldı.", (problem) => {
        setPendingClosure(problem.status === "count_mismatch" && problem.reconciliation && problem.confirmation
          ? { dayId: id, reopenCount, totals: problem.reconciliation, confirmation: problem.confirmation } : undefined);
      });
    if (saved) {
      setPendingClosure(undefined);
      setCount("");
    }
  }

  function dismissConfirmation() {
    setPendingClosure(undefined);
    confirmationDialog.current?.close();
    closeButton.current?.focus();
  }

  async function reopen() {
    if (!day) return;
    if (await write("reopen", `/${day.id}/reopen`, { reopenCount: day.reopenCount }, "Kasa yeniden açıldı.")) setCount("");
  }

  if (!snapshot || loadState !== "ready") {
    return (
      <section className={`${panel.surface} ${styles.state}`} aria-label="Kasa durumu">
        {loadState === "loading" ? <p role="status">Kasa yükleniyor…</p> :
          <PanelNotice role="alert"
            guidance={loadState === "denied" ? "Doğru şubede olduğunuzu kontrol edin. Gerekirse yöneticinizden erişim isteyin." : "Bağlantınızı kontrol edip Tekrar dene düğmesini kullanın."}>{loadState === "denied" ? (dayId ? "Kasa kaydı bu şubede bulunamadı." :
            "Bu şubenin kasa kayıtlarına erişiminiz yok.") : "Kasa hizmetine ulaşılamadı."}</PanelNotice>}
        {dayId && <Link className={panel.recordLink} href="/panel/kasa">Bugünün kasası</Link>}
        {loadState === "error" && <button className={panel.secondaryButton} type="button"
          onClick={() => { if (lifetime.current) void load(lifetime.current.signal, true); }}>Tekrar dene</button>}
      </section>
    );
  }

  const { permissions } = snapshot;
  const status = day?.closedAt ? "Kapalı" : day ? "Açık" : "Kasa açılmadı";
  const canReopen = day?.closedAt && day.businessDate === snapshot.businessDate &&
    Number.isInteger(day.reopenCount) && permissions.canOpen && permissions.canClose;
  return (
    <div className={panel.stack}>
      <dialog ref={confirmationDialog} className={styles.confirmation} aria-labelledby="cash-confirm-title"
        aria-describedby="cash-confirm-message" onCancel={(event) => {
          event.preventDefault();
          if (!active) dismissConfirmation();
        }}>
        {pendingClosure && <>
          <h2 id="cash-confirm-title">Kasa sayım farkı</h2>
          <p id="cash-confirm-message">Farkı onaylarsanız kasa günü sayılan ve beklenen tutarlar kaydedilerek kapatılır.</p>
          <dl aria-live="polite">
            <div><dt>Beklenen nakit</dt><dd>{money(pendingClosure.totals.expectedCash)}</dd></div>
            <div><dt>Sayılan nakit</dt><dd>{money(pendingClosure.totals.countedCash)}</dd></div>
            <div className={styles.difference}><dt>Sayım farkı</dt><dd>{formatCents(toCents(pendingClosure.totals.difference), true)}</dd></div>
          </dl>
          <div className={styles.confirmActions}>
            <button className={panel.secondaryButton} type="button" autoFocus disabled={Boolean(active)}
              onClick={dismissConfirmation}>Vazgeç</button>
            <button className={panel.primaryButton} type="button" disabled={Boolean(active)}
              onClick={() => void finishClose(pendingClosure.dayId, pendingClosure.reopenCount,
                pendingClosure.totals.countedCash, pendingClosure.confirmation)}>Farkı onayla ve kapat</button>
          </div>
        </>}
      </dialog>
      <section className={panel.surface} aria-labelledby="day-title">
        <header className={panel.sectionBar}>
          <div className={panel.sectionTitle}>
            <h2 id="day-title">{localDate(day?.businessDate ?? snapshot.businessDate)}</h2>
            <span className={panel.counter}>{status}</span>
          </div>
          {dayId && <Link className={panel.recordLink} href="/panel/kasa">Bugünün kasası</Link>}
          <button className={panel.secondaryButton} type="button" disabled={Boolean(active)} onClick={() => {
            if (lifetime.current) void load(lifetime.current.signal);
          }}>Yenile</button>
        </header>
        {previous && day && <PanelNotice className={`${styles.message} ${panel.error}`} role="alert">
          {localDate(day.businessDate)} tarihli kasa hâlâ açık. Bugünün kasasını açmadan önce bu günü kapatın.
        </PanelNotice>}
        {day ? (
          <p className={styles.message}>
            Açılış bakiyesi <strong>{money(day.openingAmount)}</strong>
            {day.closedAt && <> · Kapanış {businessTime.format(new Date(day.closedAt))}</>}
          </p>
        ) : permissions.canOpen ? (
          <DraftForm draftKey={`cash-register.opening.${snapshot?.businessDate}`} fields="opening" className={`${styles.form} ${styles.inline}`} aria-label="Kasa açılışı" onSubmit={open}>
            <label>Açılış bakiyesi (TL)<input name="opening" inputMode="decimal" required maxLength={15} /></label>
            <button className={panel.primaryButton} type="submit" disabled={Boolean(active)}>Kasayı aç</button>
          </DraftForm>
        ) : <p className={styles.message}>Bu iş günü için kasa kaydı yok. Açılışı yetkili kullanıcı yapabilir.</p>}
        {canReopen && <div className={`${styles.form} ${styles.inline}`}>
          <p>Kasa, kayıtlı hareketlerden hesaplanan <strong>{money(day.expectedCash)}</strong> beklenen nakitle devam eder.</p>
          <button className={panel.primaryButton} type="button" disabled={Boolean(active)} onClick={reopen}>
            {active === "reopen" ? "Yeniden açılıyor…" : "Kasayı yeniden aç"}
          </button>
        </div>}
        {notice && <PanelNotice guidance="Kasa gününü ve son hareketleri kontrol edin. Kayıt oluşmuşsa tekrar göndermeyin." className={`${styles.message} ${notice.error ? panel.error : ""}`}
          occurrence={notice} role={notice.error ? "alert" : "status"}>{notice.text}</PanelNotice>}
      </section>

      {day && (
        <>
          <section className={`${panel.cashMetrics} ${styles.metrics}`} aria-label="Kasa mutabakatı">
            <dl>
              <div><dt>Beklenen nakit (TL)</dt><dd>{money(day.expectedCash)}</dd></div>
              <div className={styles.cardTotal}><dt>Kart/POS toplamı</dt><dd>{money(day.cardTotal)}</dd></div>
              <div><dt>Sayılan nakit</dt><dd>{counted === null ? "—" : money(counted)}</dd></div>
              <div><dt>Fark</dt><dd aria-live="polite" data-difference={difference === null || difference === zero ? undefined : difference < zero ? "-1" : "1"}>
                {difference === null ? "—" : formatCents(difference, true)}
              </dd></div>
            </dl>
          </section>
          {difference !== null && difference !== zero && !showConfirmation &&
            <PanelNotice role="alert" guidance={day.closedAt
              ? "Kapanıştaki sayımı kasa hareketleriyle karşılaştırın. Farkın nedenini şube yöneticinizle kontrol edin."
              : "Nakit parayı tekrar sayın ve son kasa hareketlerini kontrol edin. Kart tahsilatlarını nakit sayımına eklemeyin."}
              action={!day.closedAt && permissions.canClose ? {
                label: "Sayımı kontrol et", run: () => document.getElementById("cash-count")?.focus()
              } : undefined}>
              Sayılan nakit ile beklenen tutar arasında {formatCents(difference, true)} fark var.
            </PanelNotice>}
          {!day.closedAt && ((permissions.canWriteMovement && !previous) || permissions.canClose) && (
            <div className={styles.actions}>
              {permissions.canWriteMovement && !previous && (
                <section className={panel.surface} aria-labelledby="move-title">
                  <header className={panel.sectionBar}><h2 id="move-title">Hareket kaydet</h2></header>
                  <DraftForm draftKey={`cash-register.movement.${day?.id}`} fields="kind amount reason reference" className={`${styles.form} ${styles.movementForm}`} aria-label="Kasa hareketi" onSubmit={move}>
                    <label>Hareket türü<select name="kind">
                      {Object.entries(manualKinds).map(([value, caption]) => <option key={value} value={value}>{caption}</option>)}
                    </select></label>
                    <label>Tutar (TL)<input name="amount" inputMode="decimal" required maxLength={15} /></label>
                    <label>Gerekçe<input name="reason" required maxLength={240} /></label>
                    <label>İşlem referansı (isteğe bağlı)<input name="reference" maxLength={80} /></label>
                    <button className={panel.primaryButton} type="submit" disabled={Boolean(active)}>Hareketi kaydet</button>
                  </DraftForm>
                </section>
              )}
              {permissions.canClose && (
                <section className={panel.surface} aria-labelledby="close-title">
                  <header className={panel.sectionBar}><h2 id="close-title">Nakit sayımı</h2></header>
                  <form className={styles.form} aria-label="Kasa kapanışı" onSubmit={close}>
                    <label>Sayılan nakit (TL)<input id="cash-count" value={count} inputMode="decimal" autoComplete="off" required maxLength={23}
                      aria-invalid={invalidCount} aria-describedby={invalidCount ? "cash-count-error" : undefined}
                      onChange={(event) => setCount(event.target.value)} /></label>
                    {invalidCount && <PanelNotice className={panel.error} id="cash-count-error" role="alert"
                      action={{ label: "Sayımı düzelt", run: () => document.querySelector<HTMLInputElement>('[aria-describedby="cash-count-error"]')?.focus() }}>
                      Sıfır veya daha büyük, en çok iki ondalıklı tutar girin.
                    </PanelNotice>}
                    <button ref={closeButton} className={panel.primaryButton} type="submit" disabled={Boolean(active) || validCount === null}>Günü kapat</button>
                  </form>
                </section>
              )}
            </div>
          )}
          <section className={panel.surface} aria-labelledby="movements-title">
            <header className={panel.sectionBar}><h2 id="movements-title">Kasa hareketleri</h2></header>
            {movementId && !selectedMovement && <PanelNotice className={styles.message} role="alert" guidance="İlgili kasa gününü açın ve hareket listesindeki referansı kontrol edin.">Kasa hareketi bulunamadı.</PanelNotice>}
            <div className={panel.tableArea} role="region" tabIndex={0} aria-labelledby="movements-title">
              <table className={panel.table} aria-labelledby="movements-title">
                <thead><tr><th scope="col">Hareket / Gerekçe</th><th scope="col" className={panel.numeric}>Tutar</th>
                  <th scope="col">Kullanıcı / Zaman</th><th scope="col">İşlem referansı</th></tr></thead>
                <tbody>
                  {day.movements.map((item) => (
                    <tr key={item.id} ref={item.id === movementId ? selectedRow : undefined}
                      tabIndex={item.id === movementId ? -1 : undefined}
                      className={item.id === movementId ? panel.recordTarget : undefined}>
                      <th scope="row">{Object.hasOwn(kindLabels, item.kind) ? kindLabels[item.kind] : item.kind}
                        <span className={styles.detail}>{item.reason}</span></th>
                      <td className={panel.numeric}>{money(item.amount)}</td>
                      <td>{item.actorSubject}<time className={styles.detail} dateTime={item.occurredAt}>
                        {businessTime.format(new Date(item.occurredAt))}
                      </time></td>
                      <td><code>{item.reference}</code>
                        {["repair_fee", "order_deposit", "order_balance", "order_deposit_refund"].includes(item.kind) &&
                          <><br /><Link href={workshopLink(branch.id, item.reference)}>İşlem kaydı</Link></>}
                      </td>
                    </tr>
                  ))}
                  {day.movements.length === 0 && <tr><td colSpan={4} className={panel.empty}>Henüz hareket yok.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
          {Boolean(day.reopenings?.length) && (
            <section className={panel.surface} aria-labelledby="reopenings-title">
              <header className={panel.sectionBar}><h2 id="reopenings-title">Önceki kapanışlar</h2></header>
              <div className={panel.tableArea} role="region" tabIndex={0} aria-labelledby="reopenings-title">
                <table className={panel.table} aria-labelledby="reopenings-title">
                  <thead><tr><th scope="col">Kapanış</th><th scope="col" className={panel.numeric}>Beklenen nakit</th>
                    <th scope="col" className={panel.numeric}>Sayılan nakit</th><th scope="col" className={panel.numeric}>Fark</th>
                    <th scope="col" className={panel.numeric}>Kart/POS toplamı</th>
                    <th scope="col">Yeniden açılış</th></tr></thead>
                  <tbody>{day.reopenings.map((item) => (
                    <tr key={item.sequence}>
                      <th scope="row"><time dateTime={item.closedAt}>{businessTime.format(new Date(item.closedAt))}</time>
                        <span className={styles.detail}>{item.closedBy}</span></th>
                      <td className={panel.numeric}>{money(item.expectedCash)}</td>
                      <td className={panel.numeric}>{money(item.countedCash)}</td>
                      <td className={panel.numeric}>{formatCents(toCents(item.countedCash) - toCents(item.expectedCash), true)}</td>
                      <td className={panel.numeric}>{money(item.cardTotal)}</td>
                      <td><time dateTime={item.reopenedAt}>{businessTime.format(new Date(item.reopenedAt))}</time>
                        <span className={styles.detail}>{item.reopenedBy}</span></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
