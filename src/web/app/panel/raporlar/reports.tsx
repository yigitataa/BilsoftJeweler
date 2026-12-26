"use client";

import { useDraftState, DraftForm } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { PanelHeading } from "../panel-components";
import { usePanelBranch } from "../panel-session";
import type { PanelQuery } from "../record-links";
import panel from "../panel.module.css";
import { ReportContent, dateText } from "./report-content";
import { reportLink, reports, type Party, type Period, type ReportFilters, type ReportKey } from "./report-links";
import type { Report } from "./report-models";
import styles from "./reports.module.css";

const periods: Record<Period, string> = {
  daily: "Günlük", monthly: "Aylık", yearly: "Yıllık", custom: "Özel tarih aralığı",
};
type Load = { state: "loading" | "error" | "denied" | "invalid" } | { state: "ready"; report: Report };

function field(query: PanelQuery, key: string) {
  const value = query[key];
  return typeof value === "string" ? value : undefined;
}

export function Reports({ query: incoming }: { query: PanelQuery }) {
  const [last, remember] = useDraftState<PanelQuery>("reports.applied", {},
    v => !!v && typeof v === "object" && Object.values(v).every(x => typeof x === "string"));
  const explicit = Object.keys(incoming).some(k => k !== "sube");
  const query = explicit ? incoming : { ...last, ...incoming };
  const { branch } = usePanelBranch();
  const rawKind = field(query, "rapor") ?? "satis";
  const rawPeriod = field(query, "donem") ?? "daily";
  const party = field(query, "cari");
  const validKind = Object.hasOwn(reports, rawKind);
  const kind = validKind ? rawKind as ReportKey : "satis";
  const validPeriod = Object.hasOwn(periods, rawPeriod);
  const validParty = !party || (kind === "cari" && (party === "customer" || party === "supplier"));
  const filters: ReportFilters = { kind, period: validPeriod ? rawPeriod as Period : "daily",
    from: field(query, "baslangic"), to: field(query, "bitis"), party: validParty ? party as Party | undefined : undefined };
  const foreignBranch = query.sube !== undefined && query.sube !== branch.id;
  const invalid = !validKind || !validPeriod || !validParty || Object.values(query).some(Array.isArray);
  useEffect(() => {
    if (explicit && !invalid && !foreignBranch) {
      const keys = ["rapor", "donem", "cari", "baslangic", "bitis"];
      remember(Object.fromEntries(keys.filter(k => typeof incoming[k] === "string").map(k => [k, incoming[k]])));
    }
  }, [incoming, explicit, invalid, foreignBranch, remember]);
  return <ReportDesk key={JSON.stringify([branch.id, filters, invalid, foreignBranch])}
    filters={filters} invalid={invalid} foreignBranch={foreignBranch} />;
}

function ReportDesk({ filters, invalid, foreignBranch }: {
  filters: ReportFilters; invalid: boolean; foreignBranch: boolean;
}) {
  const { branch, expire } = usePanelBranch();
  const router = useRouter();
  const [period, setPeriod] = useDraftState(`reports.period.${JSON.stringify(filters)}`, filters.period,
    v => Object.hasOwn(periods, v));
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [revision, setRevision] = useState(0);
  const { kind, period: selectedPeriod, from, to, party } = filters;
  const report = load.state === "ready" ? load.report : undefined;
  const state = foreignBranch ? "denied" : invalid ? "invalid" : load.state;
  const selectedDate = from ?? report?.from ?? "";

  useEffect(() => {
    if (foreignBranch || invalid) return;
    const controller = new AbortController();
    const search = new URLSearchParams({ period: selectedPeriod });
    if (from) search.set("from", from);
    if (to) search.set("to", to);
    if (party) search.set("party", party);

    async function read() {
      try {
        const response = await fetch(`/api/panel/branches/${branch.id}/reports/${reports[kind].api}?${search}`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) return expire();
        if (response.status === 403 || response.status === 404) return setLoad({ state: "denied" });
        if (response.status === 400) return setLoad({ state: "invalid" });
        if (!response.ok) throw new Error("Report unavailable");
        const data: Report = await response.json();
        if (!controller.signal.aborted) setLoad({ state: "ready", report: data });
      } catch {
        if (!controller.signal.aborted) setLoad({ state: "error" });
      }
    }
    void read();
    return () => controller.abort();
  }, [branch.id, kind, selectedPeriod, from, to, party, foreignBranch, invalid, revision, expire]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = form.get("party");
    router.push(reportLink(branch.id, {
      kind, period, from: String(form.get("from") || ""), to: period === "custom" ? String(form.get("to") || "") : undefined,
      party: value === "customer" || value === "supplier" ? value : undefined,
    }));
  }

  return <>
    <PanelHeading title="Raporlar" description={`${branch.slug} · İstanbul iş günü`} />
    <div className={panel.stack}>
      <nav className={styles.tabs} aria-label="Rapor türü">
        {(Object.keys(reports) as ReportKey[]).map((key) => <Link key={key}
          aria-current={key === kind ? "page" : undefined}
          href={reportLink(branch.id, { ...filters, kind: key, party: key === "cari" ? party : undefined })}>
          {reports[key].title}
        </Link>)}
      </nav>
      {!foreignBranch && <DraftForm draftKey={`reports.filters.${JSON.stringify(filters)}`} fields="from to party" className={`${panel.surface} ${styles.filters}`} aria-label="Rapor filtreleri" onSubmit={submit}>
        <div><label htmlFor="report-period">Dönem</label><select id="report-period" value={period} onChange={(event) => setPeriod(event.target.value as Period)}>
          {(Object.keys(periods) as Period[]).map((key) => <option value={key} key={key}>{periods[key]}</option>)}
        </select></div>
        <div><label htmlFor="report-from">{period === "custom" ? "Başlangıç" : "Referans tarihi"}</label>
          <input id="report-from" type="date" name="from" key={selectedDate} defaultValue={selectedDate} required />
        </div>
        {period === "custom" && <div><label htmlFor="report-to">Bitiş</label>
          <input id="report-to" type="date" name="to" defaultValue={to ?? selectedDate} required /></div>}
        {kind === "cari" && <div><label htmlFor="report-party">Cari türü</label><select id="report-party" name="party" defaultValue={party ?? ""}>
          <option value="">Tümü</option><option value="customer">Müşteri</option><option value="supplier">Tedarikçi</option>
        </select></div>}
        <button className={panel.primaryButton}>Raporu getir</button>
      </DraftForm>}
      <header className={styles.resultHeading}>
        <h2 className={styles.title}>{reports[kind].title}</h2>
        <p>{periods[selectedPeriod]}{report && <> · {dateText(report.from)} – {dateText(report.to)}</>}</p>
      </header>
      {report && state === "ready" ? <ReportContent report={report} branch={branch.id} /> :
        <section className={`${panel.surface} ${styles.message}`} aria-label="Rapor durumu">
          {state === "loading" ? <p role="status">Rapor yükleniyor…</p> : <PanelNotice role="alert" className={panel.error}
            guidance={state === "denied" ? "İşletme yöneticinizden rapor erişimi isteyin." : "Rapor dönemini seçin ve başlangıç tarihinin bitişten önce olduğunu doğrulayın."}
            action={state === "error" ? { label: "Raporu yeniden yükle", run: () => setRevision(value => value + 1) } : undefined}>
            {state === "denied" ? "Bu şubenin raporuna erişiminiz yok." : state === "invalid" ?
              "Rapor filtreleri geçersiz. Dönemi ve tarihleri kontrol edin." : "Rapor yüklenemedi."}
          </PanelNotice>}
          {state === "error" && <button className={panel.secondaryButton} onClick={() => {
            setLoad({ state: "loading" });
            setRevision((value) => value + 1);
          }}>Tekrar dene</button>}
        </section>}
    </div>
  </>;
}
