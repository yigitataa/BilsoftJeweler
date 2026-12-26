"use client";

import { useDraftState, DraftForm } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { purchaseLink } from "../record-links";
import { usePanelBranch } from "../panel-session";
import { decimalText } from "../decimal-text";
import styles from "../panel.module.css";
import local from "./documents.module.css";
import { PartyDetails } from "./billing-fields";
import { documentError, useDocumentRequest, type IncomingView, type Outgoing, type OutgoingView } from "./document-api";
import { ReceiptAmounts } from "./receipt-preview";

const states: Record<string, string> = {
  draft: "Taslak", uncertain: "Gönderim sonucu belirsiz", failed: "Gönderim hatası",
  sent: "Test belgesi gönderildi", cancelled: "İptal edildi", refunded: "İade kaydedildi",
};
const providerErrors: Record<string, string> = {
  provider_timeout: "Test sağlayıcısı zaman aşımına uğradı. Belge UUID ile sorgulanabilir.",
  test_rejected: "Test sağlayıcısı gönderimi reddetti. Tekrar gönderebilirsiniz.",
  provider_document_missing: "Belge, test sağlayıcısında bulunamadı.",
};

export function DocumentDisclosure({ label, children }: { label: string; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  return <details className={local.section} onToggle={(event) => setOpened(event.currentTarget.open)}>
    <summary>{label}</summary>
    {opened && <div className={styles.stack}>{children}</div>}
  </details>;
}

export function SaleDocument({ id, refunded }: { id: string; refunded: boolean }) {
  const request = useDocumentRequest();
  const [view, setView] = useState<OutgoingView>();
  const kindId = useId();
  const [kind, setKind] = useDraftState<Outgoing["kind"]>(`e-documents.kind.${id}`, "archive",
    v => !!v && ["archive", "invoice"].includes(v));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `/sales/${id}`;
  useEffect(() => {
    const controller = new AbortController();
    request<OutgoingView>(path, controller.signal).then(setView, (problem) => {
      if (!controller.signal.aborted) setError(documentError(problem));
    });
    return () => controller.abort();
  }, [path, request]);

  async function perform(action: string) {
    if (busy) return;
    if (action === "cancel" && !window.confirm("Test belgesini iptal etmek istiyor musunuz?")) return;
    setBusy(true);
    setError("");
    try {
      setView(await request<OutgoingView>(path, AbortSignal.timeout(12_000), { action, kind }));
    } catch (problem) { setError(documentError(problem)); }
    finally { setBusy(false); }
  }

  const doc = view?.document;
  const saleRefunded = refunded || Boolean(view?.saleRefundId);
  return <>
    {error && <PanelNotice guidance="Tekrar göndermeden önce belgenin son durumunu kontrol edin."
      className={styles.error} role="alert">{error}</PanelNotice>}
    {busy && <p role="status">Test belgesi işleniyor…</p>}
    {!view && !error && <p role="status">Belge durumu yükleniyor…</p>}
    {view && !view.testEnabled && <p>Bu ortamda belge sağlayıcısı kapalı.</p>}
    {view?.testEnabled && !doc && (saleRefunded ? <p>Satış iade edildi.</p> : <div className={local.actions}>
      <label htmlFor={kindId}>Test belge türü</label><select id={kindId} value={kind} onChange={(event) => setKind(event.target.value as Outgoing["kind"])}>
        <option value="archive">e-Arşiv Fatura</option><option value="invoice">e-Fatura</option>
      </select>
      <button className={styles.secondaryButton} type="button" disabled={busy} onClick={() => void perform("draft")}>
        Taslağı oluştur ve önizle
      </button>
    </div>)}
    {doc && <>
      <p className={local.testLabel}>TEST BELGESİ · Sentetik sağlayıcı</p>
      <strong className={local.documentState} data-state={doc.state} role="status">{states[doc.state]}</strong>
      {(doc.errorCode || doc.state === "failed" || doc.state === "uncertain") &&
        <PanelNotice occurrence={doc} role="alert"
          guidance="Önce belgenin durumunu sorgulayın. Gönderim doğrulanırsa belgeyi tekrar göndermeyin."
          action={view?.testEnabled && !busy ? { label: "Belge durumunu kontrol et", run: () => void perform("status") } : undefined}>
          {doc.errorCode ? providerErrors[doc.errorCode] ?? "Test sağlayıcısı hata bildirdi." : states[doc.state]}
        </PanelNotice>}
      {saleRefunded && doc.state === "sent" && <p>Satışın tam iadesi kaydedildi. Test belgesi iadesi işlenebilir.</p>}
      {view?.testEnabled && doc.state !== "cancelled" && doc.state !== "refunded" && <div className={local.actions}>
        {!saleRefunded && doc.state !== "sent" && <button className={styles.primaryButton} type="button" disabled={busy}
          onClick={() => void perform("send")}>{doc.state === "draft" ? "Test belgesini gönder" : "Tekrar dene"}</button>}
        {doc.state !== "draft" && <button className={styles.secondaryButton} type="button" disabled={busy}
          onClick={() => void perform("status")}>Durumu sorgula</button>}
        {saleRefunded && doc.state === "sent" && <button className={styles.secondaryButton} type="button" disabled={busy}
          onClick={() => void perform("refund")}>Test belgesi iadesini işle</button>}
        <button className={styles.secondaryButton} type="button" disabled={busy} onClick={() => void perform("cancel")}>Test belgesini iptal et</button>
      </div>}
      <article className={local.reference} aria-label="Test e-belgesi önizlemesi">
        <h3>{doc.kind === "archive" ? "Test e-Arşiv Fatura" : "Test e-Fatura"}</h3>
        <p>UUID {doc.id}</p>
        {doc.providerNumber && <p>Test belge numarası {doc.providerNumber}</p>}
        {doc.refundId && <p>Satış iade referansı {doc.refundId}</p>}
        <p>Düzenleme tarihi {doc.snapshot.issueDate} · Satış referansı {doc.saleId}</p>
        <div className={local.parties}>
          <PartyDetails value={doc.snapshot.issuer} title="Düzenleyen" />
          <PartyDetails value={doc.snapshot.customer} title="Alıcı" />
        </div>
        <ReceiptAmounts receipt={doc.snapshot.sale} />
      </article>
    </>}
  </>;
}

export function IncomingDocument({ id, supplierId }: { id: string; supplierId: string }) {
  const { branch } = usePanelBranch();
  const request = useDocumentRequest();
  const [view, setView] = useState<IncomingView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `/purchases/${id}`;
  useEffect(() => {
    const controller = new AbortController();
    request<IncomingView>(path, controller.signal).then(setView, (problem) => {
      if (!controller.signal.aborted) setError(documentError(problem));
    });
    return () => controller.abort();
  }, [path, request]);

  async function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const body = {
      id: String(data.get("uuid")).trim(), number: String(data.get("number")).trim(),
      issueDate: data.get("date"), amount: String(data.get("amount")).trim().replace(",", "."),
    };
    setBusy(true);
    setError("");
    try {
      setView(await request<IncomingView>(path, AbortSignal.timeout(12_000), body));
      form.reset();
    } catch (problem) { setError(documentError(problem)); }
    finally { setBusy(false); }
  }

  return <>
    {error && <PanelNotice guidance="Tekrar göndermeden önce belgenin son durumunu kontrol edin."
      className={styles.error} role="alert">{error}</PanelNotice>}
    {busy && <p role="status">Test belgesi işleniyor…</p>}
    {!view && !error && <p role="status">Belge durumu yükleniyor…</p>}
    {view?.document ? <article className={local.reference} aria-label="Bağlı tedarikçi belgesi">
      <p className={local.testLabel}>TEST BELGESİ · Sentetik gelen fatura</p>
      <p>Belge {view.document.number} · {view.document.issueDate}</p>
      <p>Tedarikçi {view.document.supplierName} · {decimalText(view.document.amount, "TL")}</p>
      <p>UUID {view.document.id}</p>
      <p>Bağlı alış {view.document.purchaseId}</p>
      <Link className={styles.recordLink} href={`${purchaseLink(branch.id, supplierId, view.document.purchaseId)}#purchase-docs-title`}>
        Alış belgesine git
      </Link>
    </article> : view?.testEnabled && <DraftForm draftKey={`e-documents.incoming.${id}`} fields="uuid number date amount" className={styles.stack} onSubmit={link} aria-label="Gelen test belgesini bağla">
      <p className={local.testLabel}>TEST BELGESİ · Sentetik gelen fatura</p>
      <div className={local.fields}>
        <label className={local.field}>Belge UUID<input name="uuid" required maxLength={36}
          pattern="[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}" /></label>
        <label className={local.field}>Belge numarası<input name="number" required maxLength={64} /></label>
        <label className={local.field}>Belge tarihi<input name="date" type="date" required /></label>
        <label className={local.field}>Belge tutarı (TL)<input name="amount" inputMode="decimal" required /></label>
      </div>
      <button className={styles.secondaryButton} disabled={busy}>Test belgesini alışa bağla</button>
    </DraftForm>}
    {view && !view.testEnabled && !view.document && <p>Bu ortamda belge sağlayıcısı kapalı.</p>}
  </>;
}
