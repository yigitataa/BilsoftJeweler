"use client";

import { usePrivateDraft } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useEffect, useState, type FormEvent } from "react";
import { PanelHeading } from "../panel-components";
import { usePanelBranch } from "../panel-session";
import styles from "../panel.module.css";
import local from "./documents.module.css";
import { BillingFields, newParty } from "./billing-fields";
import { documentError, useDocumentRequest, type BillingParty, type ReceiptStyle, type Settings } from "./document-api";

export function DocumentSettings() {
  const { branch } = usePanelBranch();
  return <>
    <PanelHeading title="Belge Ayarları" description="Şubeye ait fiş ve test belgesi ayarları" source={branch.slug} />
    <SettingsForm key={branch.id} />
  </>;
}

function SettingsForm() {
  const request = useDocumentRequest();
  const [loaded, setValue] = useState<Settings>();
  const [edit, change] = usePrivateDraft<Settings>("documents.settings");
  const value = loaded && (edit ?? loaded);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    request<Settings>("/settings", controller.signal).then(setValue, (problem) => {
      if (!controller.signal.aborted) { setError(true); setFeedback(documentError(problem)); }
    });
    return () => controller.abort();
  }, [request]);

  const updateReceipt = (patch: Partial<ReceiptStyle>) => value && change({ ...value, receipt: { ...value.receipt, ...patch } });

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !value) return;
    setBusy(true);
    setFeedback("");
    try {
      setValue(await request<Settings>("/settings", AbortSignal.timeout(12_000), value));
      change(undefined);
      setError(false);
      setFeedback("Şubenin belge ayarları kaydedildi.");
    } catch (problem) {
      setError(true);
      setFeedback(documentError(problem));
    } finally { setBusy(false); }
  }

  return <section className={styles.surface}>
    <header className={styles.sectionBar}><h2>Fiş ve belge ayarları</h2></header>
    <div className={local.settingsBody}>
      {!value && !feedback && <p role="status">Belge ayarları yükleniyor…</p>}
      {value && <form className={styles.stack} onSubmit={save}>
        <fieldset className={styles.stack} disabled={busy}>
          <legend>Yazdırılabilir fiş</legend>
          <div className={local.fields}>
            <label className={local.field}>Mağaza adı<input required maxLength={120} value={value.receipt.storeName}
              onChange={(event) => updateReceipt({ storeName: event.target.value })} /></label>
            <label className={local.field}>İletişim bilgisi<input maxLength={240} value={value.receipt.contact ?? ""}
              onChange={(event) => updateReceipt({ contact: event.target.value || undefined })} /></label>
            <div className={local.field}><label htmlFor="receipt-paper">Kâğıt ölçüsü</label><select id="receipt-paper" value={value.receipt.paper}
              onChange={(event) => updateReceipt({ paper: event.target.value as ReceiptStyle["paper"] })}>
              <option value="58mm">58 mm</option><option value="80mm">80 mm</option><option value="a4">A4</option>
            </select></div>
            <label className={local.field}>Yazı boyutu (pt)<input type="number" min={9} max={18} required value={value.receipt.fontSize}
              onChange={(event) => updateReceipt({ fontSize: Number(event.target.value) })} /></label>
            <label className={local.field}>Logo (PNG veya JPEG, en çok 100 KB)
              <input type="file" accept="image/png,image/jpeg" onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (file.size > 100_000) { setError(true); setFeedback("Logo en çok 100 KB olabilir."); return; }
                const reader = new FileReader();
                reader.onload = () => { if (typeof reader.result === "string") updateReceipt({ logo: reader.result }); };
                reader.readAsDataURL(file);
              }} />
            </label>
            {value.receipt.logo && <div>
              {/* The validated branch upload is a local raster data URL. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className={local.logo} src={value.receipt.logo} alt="Fiş logosu" />
              <button className={styles.secondaryButton} type="button" onClick={() => updateReceipt({ logo: undefined })}>Logoyu kaldır</button>
            </div>}
          </div>
        </fieldset>
        <fieldset className={styles.stack} disabled={busy}>
          <legend>Test belgesini düzenleyen taraf</legend>
          <p>Sentetik belge için örnek kimlik ve adres bilgileri kullanın.</p>
          <BillingFields value={value.issuer ?? newParty()} change={(issuer) => change({ ...value, issuer })} />
        </fieldset>
        <button className={styles.primaryButton} disabled={busy}>{busy ? "Ayarlar kaydediliyor…" : "Ayarları kaydet"}</button>
      </form>}
      {feedback && <PanelNotice guidance="Seçili şubeyi ve zorunlu belge alanlarını gözden geçirin."
        className={error ? styles.error : styles.hint} role={error ? "alert" : "status"}>{feedback}</PanelNotice>}
    </div>
  </section>;
}

export function CustomerBilling({ id }: { id: string }) {
  const request = useDocumentRequest();
  const [loaded, setValue] = useState<BillingParty>();
  const [edit, change] = usePrivateDraft<BillingParty>(`documents.customer.${id}`);
  const value = loaded && (edit ?? loaded);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState(false);
  const path = `/customers/${id}`;

  useEffect(() => {
    const controller = new AbortController();
    request<BillingParty>(path, controller.signal).then(setValue, (problem) => {
      if (!controller.signal.aborted) { setError(true); setFeedback(documentError(problem)); }
    });
    return () => controller.abort();
  }, [path, request]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!value || busy) return;
    setBusy(true);
    setFeedback("");
    try {
      setValue(await request<BillingParty>(path, AbortSignal.timeout(12_000), value));
      change(undefined);
      setError(false);
      setFeedback("Müşteri belge bilgileri kaydedildi.");
    } catch (problem) {
      setError(true);
      setFeedback(documentError(problem));
    } finally { setBusy(false); }
  }
  return <div className={styles.stack}>
    {value && <form className={styles.stack} aria-label="Müşteri belge bilgileri" onSubmit={save}>
      <fieldset disabled={busy} className={styles.stack}>
        <BillingFields value={value} change={change} />
        <button className={styles.secondaryButton}>Belge bilgilerini kaydet</button>
      </fieldset>
    </form>}
    {feedback && <PanelNotice guidance="Seçili şubeyi ve zorunlu belge alanlarını gözden geçirin."
      role={error ? "alert" : "status"}>{feedback}</PanelNotice>}
  </div>;
}
