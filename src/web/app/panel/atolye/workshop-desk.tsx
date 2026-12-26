"use client";

import { useDraftState } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePanelBranch } from "../panel-session";
import styles from "../panel.module.css";
import { branchValue, recordId, type PanelQuery } from "../record-links";
import { ConversionDetails, DispatchForm } from "./conversion-forms";
import { JobDetails, OpenJobForm, jobState } from "./job-forms";
import local from "./workshop.module.css";
import { kindNames, useWorkshopRequest, workError, type Customer, type JobKind, type Lot, type Product, type Workshop, type Write } from "./workshop-api";

type View = JobKind | "conversion";
type Setup = { workshop: Workshop; customers: Customer[]; products: Product[]; lots: Lot[] };
const tabs: View[] = ["custody", "repair", "order", "conversion"];

export function WorkshopDesk({ query }: { query: PanelQuery }) {
  const { branch } = usePanelBranch();
  const focus = branchValue(query, branch.id, "kayit", recordId);
  return <BranchDesk key={`${branch.id}/${focus ?? ""}/${query.gorunum ?? ""}`} focus={focus} initialConversion={query.gorunum === "hurda"} />;
}

function BranchDesk({ focus, initialConversion }: { focus?: string; initialConversion: boolean }) {
  const { branch } = usePanelBranch();
  const request = useWorkshopRequest();
  const [view, setView] = useDraftState<View>(`workshop-desk.view.${focus ?? initialConversion}`, initialConversion ? "conversion" : "custody",
    v => ["custody", "repair", "order", "conversion"].includes(v));
  const [setup, setSetup] = useState<Setup>();
  const [filter, setFilter] = useDraftState(`workshop-desk.filter.${focus ?? initialConversion}`, "");
  const [history, setHistory] = useDraftState(`workshop-desk.history.${focus ?? initialConversion}`, "all");
  const [openId, setOpenId] = useDraftState(`workshop-desk.openId.${focus ?? initialConversion}`, focus,
    v => typeof v === "string");
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const retries = useRef(new Map<string, string>());

  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await request<Workshop>("/workshop", signal);
    const permissions = snapshot.permissions;
    const [customers, products, lots] = await Promise.all([
      permissions.canManage ? request<{ parties: Customer[] }>("/accounts", signal).then(data => data.parties.filter(party => party.kind === "customer")) : [],
      permissions.canConvert ? request<{ products: Product[] }>("/inventory", signal).then(data => data.products) : [],
      permissions.canConvert ? request<{ lots: Lot[] }>("/gold", signal).then(data => data.lots) : [],
    ]);
    if (!signal.aborted) setSetup({ workshop: snapshot, customers, products, lots });
  }, [request]);

  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    void load(current.signal).catch(error => {
      if (!current.signal.aborted) setNotice({ text: workError(error), error: true });
    });
    return () => current.abort();
  }, [load]);

  useEffect(() => {
    if (!focus || !setup) return;
    const job = setup.workshop.jobs.find(item => item.id === focus);
    if (job) setView(job.kind);
    else if (setup.workshop.conversions.some(item => item.id === focus)) setView("conversion");
  }, [focus, setup]);

  const write: Write = async (event, path, payload) => {
    event.preventDefault();
    const signal = controller.current?.signal;
    if (!signal || writing.current) return;
    const form = event.currentTarget;
    writing.current = true;
    setBusy(true);
    setNotice(undefined);
    const key = JSON.stringify([path, payload]);
    const requestId = retries.current.get(key) ?? crypto.randomUUID();
    retries.current.set(key, requestId);

    let saved: { id: string } | undefined;
    try {
      saved = await request<{ id: string }>(`/workshop${path}`, signal, { ...payload, requestId });
      if (signal.aborted) return;
      retries.current.delete(key);
      form.reset();
      setOpenId(saved.id);
      setFilter("");
      setHistory("all");
      await load(signal);
      if (!signal.aborted) setNotice({ text: "İşlem kaydedildi.", error: false });
    } catch (error) {
      if (!signal.aborted) setNotice({
        text: saved ? "İşlem kaydedildi. Listeyi güncellemek için Yenile’yi seçin." : workError(error), error: true,
      });
    } finally {
      writing.current = false;
      if (!signal.aborted) setBusy(false);
    }
  };

  function refresh() {
    const signal = controller.current?.signal;
    if (!signal) return;
    setNotice(undefined);
    void load(signal).catch(error => {
      if (!signal.aborted) setNotice({ text: workError(error), error: true });
    });
  }

  const permissions = setup?.workshop.permissions;
  const needle = filter.trim().toLocaleLowerCase("tr");
  const jobs = setup?.workshop.jobs.filter(job => job.kind === view &&
    (history === "all" || (history === "closed") === ["delivered", "cancelled"].includes(job.status)) &&
    `${job.customerName} ${job.description} ${job.id}`.toLocaleLowerCase("tr").includes(needle)) ?? [];
  const conversions = setup?.workshop.conversions.filter(item =>
    (history === "all" || (history === "closed") === (item.status === "returned")) &&
    `${item.lotId} ${item.id} ${item.dispatch.holder}`.toLocaleLowerCase("tr").includes(needle)) ?? [];
  const lots = setup?.lots.filter(lot => lot.status === "available" &&
    !setup.workshop.conversions.some(item => item.lotId === lot.receipt.id)) ?? [];

  return <div className={styles.stack}>
    <div className={local.switcher} role="group" aria-label="Atölye işlem türü">
      {tabs.map(tab => <button key={tab} type="button" aria-pressed={view === tab}
        className={view === tab ? styles.primaryButton : styles.secondaryButton}
        onClick={() => { setView(tab); setFilter(""); setHistory("all"); }}
        disabled={busy}>{tab === "conversion" ? "Hurda dönüşümü" : kindNames[tab]}</button>)}
      <button className={styles.secondaryButton} type="button" disabled={busy} onClick={refresh}>Yenile</button>
    </div>
    {notice && <PanelNotice guidance="İş emrinin son durumunu ve seçilen parçayı kontrol edin."
      occurrence={notice} role={notice.error ? "alert" : "status"} className={notice.error ? styles.error : local.notice}>{notice.text}</PanelNotice>}
    {!setup && !notice && <p role="status">Atölye kayıtları yükleniyor…</p>}
    {setup && permissions && <>
      {view === "conversion" ? permissions.canConvert && <section className={styles.surface}>
        <header className={styles.sectionBar}><h2>Hurda gönderimi</h2></header>
        <div className={local.body}><DispatchForm lots={lots} busy={busy} write={write} /></div>
      </section> : permissions.canManage && <section className={styles.surface}>
        <header className={styles.sectionBar}><h2>Yeni {kindNames[view].toLocaleLowerCase("tr")}</h2></header>
        <div className={local.body}><OpenJobForm key={view} kind={view} customers={setup.customers}
          permissions={permissions} busy={busy} write={write} /></div>
      </section>}
      <section className={styles.surface}>
        <header className={styles.sectionBar}><h2>{view === "conversion" ? "Dönüşüm kayıtları" : `${kindNames[view]} kayıtları`}</h2></header>
        <div className={local.body}>
          {view !== "conversion" && view !== "order" && <p>Müşteriye ait parçalar</p>}
          <div className={local.grid}>
            <label>Kaydı ara<input type="search" value={filter} onChange={event => setFilter(event.target.value)} /></label>
            <label>Durum filtresi<select value={history} onChange={event => setHistory(event.target.value)}>
              <option value="all">Tümü</option><option value="open">Açık kayıtlar</option><option value="closed">Kapanan kayıtlar</option>
            </select></label>
          </div>
          {(view === "conversion" ? conversions.length : jobs.length) === 0 && <p>Kayıt bulunamadı.</p>}
          {jobs.map(job => <details key={job.id} open={openId === job.id} className={`${local.record} ${focus === job.id ? local.target : ""}`}
            onToggle={event => { if (event.currentTarget.open) setOpenId(job.id); else setOpenId(current => current === job.id ? undefined : current); }}>
            <summary>{job.description} · {job.customerName} · {jobState(job)}</summary>
            <JobDetails job={job} branch={branch.id} permissions={permissions} busy={busy} write={write} />
          </details>)}
          {view === "conversion" && conversions.map(item => <details key={item.id} open={openId === item.id} className={`${local.record} ${focus === item.id ? local.target : ""}`}
            onToggle={event => { if (event.currentTarget.open) setOpenId(item.id); else setOpenId(current => current === item.id ? undefined : current); }}>
            <summary>{item.dispatch.holder} · {item.destination === "melting" ? "Eritme" : "Atölye"} · {item.return ? "Stoka alındı" : "Dönüşümde"}</summary>
            <ConversionDetails conversion={item} branch={branch.id} products={setup.products} canConvert={permissions.canConvert} busy={busy} write={write} />
          </details>)}
        </div>
      </section>
    </>}
  </div>;
}
