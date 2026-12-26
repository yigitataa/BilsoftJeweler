"use client";

import { useDraftState, DraftForm } from "../panel-drafts";
import Link from "next/link";
import { ReceiptButton } from "../belgeler/receipt-preview";
import { decimalText } from "../decimal-text";
import { cashLink } from "../record-links";
import styles from "../panel.module.css";
import local from "./workshop.module.css";
import { formDecimal, formText, kindNames, paymentNames, states, type Customer, type Event,
  type Job, type JobAction, type JobKind, type Permissions, type Write } from "./workshop-api";

const dateTime = new Intl.DateTimeFormat("tr-TR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Istanbul" });
export const targetDate = (date: string) => date.split("-").reverse().join(".");
export const jobState = (job: Job) => job.kind === "order" && job.status === "accepted" ? "Sipariş alındı" : states[job.status];

export function History({ events }: { events: Event[] }) {
  return <ol className={local.history}>{events.map(entry => <li key={entry.id}>
    <strong>{states[entry.action]}</strong> · <time dateTime={entry.occurredAt}>{dateTime.format(new Date(entry.occurredAt))}</time>
    <br />Sorumlu {entry.actor}{entry.holder && <> · Teslim alan {entry.holder}</>}
    {entry.note && <><br />{entry.note}</>}
  </li>)}</ol>;
}

export function OpenJobForm({ kind, customers, permissions, busy, write }: {
  kind: JobKind; customers: Customer[]; permissions: Permissions; busy: boolean; write: Write;
}) {
  const order = kind === "order";
  return <DraftForm draftKey={`job-forms.open.${kind}`} fields="customerId description targetDate quantity holder physicalGrams metalGrams fineness amount deposit note" className={local.grid} onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const fineness = formText(fields, "fineness");
    write(event, "/jobs", {
      kind, customerId: formText(fields, "customerId"), description: formText(fields, "description"),
      quantity: order ? 1 : Number(formText(fields, "quantity")), holder: formText(fields, "holder") || null,
      physicalGrams: formDecimal(fields, "physicalGrams") || null, metalGrams: formDecimal(fields, "metalGrams") || null,
      fineness: fineness ? Number(fineness) : null, targetDate: formText(fields, "targetDate") || null,
      amount: formDecimal(fields, "amount") || "0", deposit: formDecimal(fields, "deposit") || "0", note: formText(fields, "note"),
    });
  }}>
    <label>Müşteri<select name="customerId" required defaultValue="">
      <option value="">Müşteri seçin</option>
      {customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
    </select></label>
    <label>{order ? "Ürün talebi" : "Ürün açıklaması"}<input name="description" maxLength={240} required /></label>
    {order ? <label>Hedef teslim tarihi<input type="date" name="targetDate" required /></label> : <>
      <label>Adet<input type="number" name="quantity" min={1} max={10000} defaultValue={1} required /></label>
      <label>Teslim alan<input name="holder" maxLength={120} required /></label>
      <label>Fiziksel gram (isteğe bağlı)<input name="physicalGrams" inputMode="decimal" /></label>
      <label>Metal gram (isteğe bağlı)<input name="metalGrams" inputMode="decimal" /></label>
      <label>Milyem (metal gram ile)<input name="fineness" type="number" min={1} max={1000} /></label>
    </>}
    {kind !== "custody" && <label>{order ? "Anlaşılan bedel (TL)" : "Tamir bedeli (TL)"}
      <input name="amount" inputMode="decimal" defaultValue={order ? undefined : "0,00"} required /></label>}
    {order && permissions.canCollect && <label>Kapora (TL)<input name="deposit" inputMode="decimal" defaultValue="0,00" /></label>}
    <label>Not<input name="note" maxLength={240} /></label>
    <div className={local.actions + " " + local.span}>
      <button type="submit" className={styles.primaryButton} disabled={busy || !customers.length}>{kindNames[kind]} kaydet</button>
      {!customers.length && <Link href="/panel/cari">Müşteri kartı aç</Link>}
    </div>
  </DraftForm>;
}

type Action = { action: JobAction; label: string; holder?: string; expectedCash?: string };

function availableActions(job: Job, access: Permissions): Action[] {
  if (!access.canManage) return [];
  if (job.kind === "custody" && job.status === "accepted")
    return [{ action: "delivered", label: "Emaneti teslim et", holder: "Teslim alan müşteri / temsilci" }];
  if (job.kind === "repair") {
    if (job.status === "accepted") return [{ action: "sent", label: "Atölyeye gönder", holder: "Atölyedeki sorumlu" }];
    if (job.status === "sent") return [{ action: "ready", label: "Teslime hazır kaydet", holder: "Teslim için sorumlu" }];
    if (job.status === "ready" && job.remaining === "0.00")
      return [{ action: "delivered", label: "Tamiri teslim et", holder: "Teslim alan müşteri / temsilci" }];
    if (job.status === "ready" && access.canCollect)
      return [{ action: "collected", label: "Tamir bedelini tahsil et", expectedCash: job.remaining }];
  }
  if (job.kind === "order" && (job.status === "accepted" || job.status === "ready")) {
    const actions: Action[] = [];
    if (job.status === "accepted") actions.push({ action: "ready", label: "Siparişi hazır kaydet" });
    if (job.status === "ready" && (access.canCollect || job.remaining === "0.00"))
      actions.push({ action: "delivered", label: "Siparişi teslim et", expectedCash: job.remaining });
    if (access.canCancel) actions.push({ action: "cancelled", label: "Siparişi iptal et", expectedCash: job.collected });
    return actions;
  }
  return [];
}

function JobActions({ job, permissions, busy, write }: { job: Job; permissions: Permissions; busy: boolean; write: Write }) {
  const [selected, select] = useDraftState(`job-forms.selected.${job.id}`, "");
  const actions = availableActions(job, permissions);
  const next = actions.find(item => item.action === selected) ?? actions[0];
  if (!next) return job.status === "delivered" || job.status === "cancelled" ? null :
    <p className={styles.hint}>Bu durumda işlemi ilerletmek için şube yetkisi gerekir.</p>;

  return <DraftForm draftKey={`job-forms.action.${job.id}.${next.action}`} fields="holder note" className={`${local.grid} ${local.nextAction}`} aria-label="Sıradaki işlem" key={next.action} onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    write(event, `/jobs/${job.id}/events`, {
      action: next.action, note: formText(fields, "note"), holder: formText(fields, "holder") || null,
      expectedCash: next.expectedCash ?? null,
    });
  }}>
    <h4 className={local.span}>Sıradaki işlem · {next.label}</h4>
    {actions.length > 1 && <label>İşlem<select value={next.action} onChange={event => select(event.target.value)}>
      {actions.map(item => <option key={item.action} value={item.action}>{item.label}</option>)}
    </select></label>}
    {next.holder && <label>{next.holder}<input name="holder" required maxLength={120} /></label>}
    <label>Açıklama<input name="note" required maxLength={240} /></label>
    {next.expectedCash !== undefined && <p className={`${local.span} ${local.confirmAmount}`}>
      {next.action === "cancelled" ? "Kapora iadesi" : "TL kasa tahsilatı"} <strong>{decimalText(next.expectedCash, "TL")}</strong>
    </p>}
    <div className={local.actions + " " + local.span}>
      <button className={styles.primaryButton} type="submit" disabled={busy}>{next.label}</button>
    </div>
  </DraftForm>;
}

export function JobDetails({ job, branch, permissions, busy, write }: {
  job: Job; branch: string; permissions: Permissions; busy: boolean; write: Write;
}) {
  const deposit = job.payments.find(payment => payment.kind === "deposit");
  const delivery = job.history.find(entry => entry.action === "delivered");
  return <div className={styles.stack}>
    <dl className={local.metrics}>
      <div><dt>Güncel durum</dt><dd>{jobState(job)}</dd></div>
      <div><dt>Kayıt referansı</dt><dd>{job.id}</dd></div>
      <div><dt>Müşteri</dt><dd>{job.customerName}</dd></div>
      {job.kind !== "order" && <>
        <div><dt>Adet</dt><dd>{job.quantity}</dd></div>
        {job.holder && <div><dt>{delivery ? "Teslim edilen kişi" : "Parça kimde"}</dt><dd>{job.holder}</dd></div>}
        {job.physicalGrams && <div><dt>Fiziksel ağırlık</dt><dd>{decimalText(job.physicalGrams, "g")}</dd></div>}
        {job.metalGrams && <div><dt>Metal ağırlığı</dt><dd>{decimalText(job.metalGrams, "g")} · {job.fineness} milyem</dd></div>}
      </>}
      {job.targetDate && <div><dt>Hedef teslim</dt><dd>{targetDate(job.targetDate)}</dd></div>}
      {job.kind !== "custody" && <>
        <div><dt>Anlaşılan bedel</dt><dd>{decimalText(job.amount, "TL")}</dd></div>
        {job.kind === "order" && <div><dt>Kapora</dt><dd>{decimalText(deposit?.amount ?? "0.00", "TL")}</dd></div>}
        <div><dt>Net tahsilat</dt><dd>{decimalText(job.collected, "TL")}</dd></div>
        <div><dt>Kalan</dt><dd>{decimalText(job.remaining, "TL")}</dd></div>
      </>}
    </dl>
    <JobActions job={job} permissions={permissions} busy={busy} write={write} />
    {job.kind === "custody" && <div className={local.actions}>
      <ReceiptButton id={job.id} kind="custody_acceptance" label="Kabul fişi" />
      {delivery && <ReceiptButton id={delivery.id} kind="custody_delivery" label="Teslim fişi" />}
    </div>}
    <h4>İşlem geçmişi</h4>
    <History events={job.history} />
    {job.payments.length > 0 && <ul className={local.history}>{job.payments.map(payment => <li key={payment.id}>
      {paymentNames[payment.kind]} · {decimalText(payment.amount, "TL")} ·{" "}
      <Link href={cashLink(branch, payment.cashDayId, payment.id)}>Kasa hareketi</Link>
      {payment.sourceId && <> · Kaynak tahsilat {payment.sourceId}</>}
    </li>)}</ul>}
  </div>;
}
