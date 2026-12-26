"use client";

import { useDraftState } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useEffect, useState } from "react";
import { usePanelBranch } from "../panel-session";
import { branchValue, recordId, type PanelQuery } from "../record-links";
import panel from "../panel.module.css";
import styles from "./ops.module.css";
import { StockCountDesk } from "./stock-count";
import { TransferDesk } from "./transfers";
import { OpeningDesk } from "./opening";
import { useStockRequest, problem, type Access } from "./stock-ops-api";

const views = { sayim: "Stok sayımı", transfer: "Şube transferi", acilis: "Açılış aktarımı" };

export function StockOperations({ query }: { query: PanelQuery }) {
  const { branch } = usePanelBranch();
  return <BranchOperations key={branch.id} branch={branch.id} query={query} />;
}

function BranchOperations({ branch, query }: { branch: string; query: PanelQuery }) {
  const request = useStockRequest();
  const initial = query.gorunum === "transfer" || query.gorunum === "acilis" ? query.gorunum : "sayim";
  const [view, setView] = useDraftState<keyof typeof views>(`stock-operations.view.${query.gorunum}`, initial,
    v => Object.hasOwn(views, v));
  const [access, setAccess] = useState<Access>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    request<Access>("", controller.signal).then(
      result => { if (!controller.signal.aborted) setAccess(result); },
      failure => { if (!controller.signal.aborted) setError(problem(failure)); },
    );
    return () => controller.abort();
  }, [request]);
  const record = branchValue(query, branch, "kayit", recordId);
  const source = branchValue(query, branch, "kaynak", /^[1-9]\d{0,18}$/);

  return <div className={panel.stack}>
    <div className={styles.switcher} role="group" aria-label="Stok işlemi">
      {(Object.keys(views) as (keyof typeof views)[]).map(name => <button key={name} type="button" aria-pressed={name === view}
        className={name === view ? panel.primaryButton : panel.secondaryButton} onClick={() => setView(name)}>{views[name]}</button>)}
    </div>
    {error && <PanelNotice guidance="Seçili şubeye erişiminizi kontrol edin. Yetkiniz eksikse işletme yöneticisine başvurun."
      className={panel.error} role="alert">{error}</PanelNotice>}
    {!access && !error && <p role="status">Şube yetkileri yükleniyor…</p>}
    {access && (view === "sayim" ? <StockCountDesk access={access} initial={initial === view ? record : undefined} /> :
      view === "transfer" ? <TransferDesk access={access} branch={branch} initial={initial === view && record && source
        ? { id: record, source } : undefined} /> :
      <OpeningDesk access={access} />)}
  </div>;
}
