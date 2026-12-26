"use client";

import { DraftForm, useDraftState } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useEffect, useRef, useState, type FormEvent } from "react";
import panel from "../panel.module.css";
import styles from "./ops.module.css";
import { countStatus, field, messages, pieceState, problem, stamp, StockError, useStockOperation,
  type Access, type CountHeader, type CountRow, type CountView } from "./stock-ops-api";

export function StockCountDesk({ access, initial }: { access: Access; initial?: string }) {
  const { request, run, busy, notice, setNotice } = useStockOperation();
  const [list, setList] = useState<CountHeader[]>();
  const [view, setView] = useState<CountView>();
  const [last, remember] = useDraftState("counts.selected", "");
  const [restored] = useState(last);
  const startKey = useRef<string | undefined>(undefined);
  const scanner = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    request<CountHeader[]>("/counts", signal).then(async entries => {
      const open = initial ?? entries.find(e => e.id === restored)?.id ?? entries.find(entry => !entry.appliedAt)?.id;
      if (!signal.aborted) setList(entries);
      if (open) {
        const count = await request<CountView>(`/counts/${open}`, signal);
        if (!signal.aborted) setView(count);
      }
    }).catch(error => { if (!signal.aborted) setNotice({ text: problem(error), error: true }); });
    return () => controller.abort();
  }, [request, initial, restored, setNotice]);

  const count = view?.header;
  useEffect(() => {
    if (count && !initial) remember(count.id);
  }, [count, initial, remember]);
  const rows = view?.rows ?? [];
  const review = rows.filter(row => row.conflict);
  const open = list?.some(entry => !entry.appliedAt);

  function saveCount(next: CountView) {
    setView(next);
    setList(entries => [next.header, ...(entries ?? []).filter(entry => entry.id !== next.header.id)]);
  }

  function updated(error: unknown) {
    if (error instanceof StockError && error.detail && typeof error.detail === "object" && "header" in error.detail) {
      saveCount(error.detail as CountView);
    }
  }

  function change(action: string, body: object, success: string) {
    if (!count) return;
    void run(async signal => {
      saveCount(await request<CountView>(`/counts/${count.id}/${action}`, signal, body));
      setNotice({ text: success });
    }, updated);
  }

  function scan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!count) return;
    const form = event.currentTarget;
    const barcode = field(new FormData(form), "barcode");
    void run(async signal => {
      const result = await request<{ scanStatus: string; count: CountView }>(`/counts/${count.id}/scan`, signal, { barcode });
      saveCount(result.count);
      setNotice({ text: result.scanStatus === "scanned" ? "Barkod sayıldı." : messages[result.scanStatus],
        warning: result.scanStatus !== "scanned" });
      form.reset();
    }).finally(() => scanner.current?.focus());
  }

  return <div className={panel.stack}>
    {notice && <PanelNotice guidance="Sayım listesini fiilî stokla karşılaştırın. Farklı çıkan barkodları yeniden kontrol edin."
      occurrence={notice} role={notice.error || notice.warning ? "alert" : "status"} className={notice.error ? panel.error : notice.warning ? styles.warning : undefined}>{notice.text}</PanelNotice>}
    <section className={panel.surface}>
      <header className={panel.sectionBar}><h2>Sayım oturumları</h2></header>
      <div className={styles.body}>
        <div className={styles.form}>
          {access.canCount && <button className={panel.primaryButton} type="button" disabled={busy || !list || open} onClick={() => void run(async signal => {
            startKey.current ??= crypto.randomUUID();
            const result = await request<CountView>("/counts", signal, { requestId: startKey.current });
            startKey.current = undefined;
            saveCount(result);
            setNotice({ text: "Başlangıç stoku kaydedildi." });
          })}>Sayımı başlat</button>}
          {list && list.length > 0 && <label>Sayım kaydı<select disabled={busy} value={count?.id ?? ""} onChange={event => {
            const id = event.target.value;
            if (!id) return;
            void run(async signal => setView(await request<CountView>(`/counts/${id}`, signal)));
          }}><option value="">Sayım seçin</option>
            {list.map(item => <option value={item.id} key={item.id}>{stamp(item.startedAt)} · {countStatus(item)}</option>)}
          </select></label>}
          {count && <button className={panel.secondaryButton} type="button" disabled={busy} onClick={() =>
            void run(async signal => setView(await request<CountView>(`/counts/${count.id}`, signal)))}>Sayımı yenile</button>}
        </div>
        {!list && !notice && <p role="status">Sayımlar yükleniyor…</p>}
        {list?.length === 0 && <p>Bu şubede sayım yok.</p>}
      </div>
    </section>

    {view && count && <section className={panel.surface} aria-label="Sayım detayı">
      <header className={panel.sectionBar}><h2>{countStatus(count)}</h2></header>
      <div className={styles.body}>
        <p>Başlangıç {stamp(count.startedAt)} · {count.startedBy}</p>
        {count.finishedAt && <p>Bitiren {count.finishedBy} · {stamp(count.finishedAt)}</p>}
        {count.appliedAt && <p>Onaylayan {count.appliedBy} · {stamp(count.appliedAt)} · {count.reason}</p>}
        {!count.finishedAt && access.canCount && <>
          <DraftForm draftKey={`stock-count.scan.${count.id}`} fields="barcode" className={styles.form} onSubmit={scan} aria-label="Barkod sayımı">
            <label>Barkod<input ref={scanner} name="barcode" autoComplete="off" required maxLength={80} readOnly={busy} /></label>
            <button className={panel.primaryButton} disabled={busy}>Barkodu say</button>
          </DraftForm>
          <div className={styles.menu}><button className={panel.secondaryButton} disabled={busy} type="button"
            onClick={() => change("finish", {}, "Sayım bitti. Stok farkı onay bekliyor.")}>Sayımı bitir</button></div>
        </>}
        <div>
          <PieceList title="Beklenen" rows={rows.filter(row => row.expected)} />
          <PieceList title="Sayılan" rows={rows.filter(row => row.scanned)} />
          <PieceList title="Eksik" rows={rows.filter(row => row.expected && !row.scanned)} />
          <PieceList title="Fazla" rows={rows.filter(row => !row.expected && row.scanned)} />
        </div>
        {view.issues.length > 0 && <div>
          <h3>Sayıma alınmayan barkodlar</h3>
          <ul>{view.issues.map(issue => <li key={issue.barcode}>{issue.barcode} · {messages[issue.reason]}</li>)}</ul>
        </div>}
        {review.length > 0 && <div className={panel.stack}>
          <h3>İnceleme gereken parçalar ({review.filter(row => !row.decision).length})</h3>
          {review.map(row => <div key={row.barcode} className={styles.record}>
            <p><strong>{row.barcode}</strong> · {row.name} · Güncel durum {pieceState[row.state]}</p>
            {row.decision && <p>İncelendi · {row.reviewedBy} · {row.reviewReason}</p>}
            {count.finishedAt && !count.appliedAt && access.canManageStock &&
              <DraftForm draftKey={`stock-count.review.${count.id}.${row.barcode}.${row.version}`} fields="reason" key={row.version} className={styles.form} onSubmit={event => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                change("review", { barcode: row.barcode, version: row.version, decision: field(data, "decision"),
                  reason: field(data, "reason") }, "Parça güncel durumuyla doğrulandı.");
              }}>
                <label>İnceleme kararı<select name="decision" defaultValue={row.decision ?? "keep"}>
                  <option value="keep">Güncel stok durumunu koru</option>
                  {!row.scanned && row.state === "stock" && <option value="missing">Güncel parçayı eksik doğrula</option>}
                  {row.scanned && row.state === "missing" && <option value="found">Güncel parçayı bulundu doğrula</option>}
                </select></label>
                <label>İnceleme gerekçesi<input name="reason" maxLength={240} required defaultValue={row.reviewReason ?? ""} /></label>
                <button className={panel.secondaryButton} disabled={busy}>İncelemeyi kaydet</button>
              </DraftForm>}
          </div>)}
        </div>}
        {count.finishedAt && !count.appliedAt && access.canManageStock &&
          <DraftForm draftKey={`stock-count.apply.${count.id}`} fields="reason" className={styles.form} aria-label="Stok farkı onayı" onSubmit={event => {
            event.preventDefault();
            change("apply", { reason: field(new FormData(event.currentTarget), "reason") }, "Sayım farkı stoka uygulandı.");
          }}>
            <label>Stok farkı gerekçesi<input name="reason" maxLength={240} required /></label>
            <button className={panel.primaryButton} disabled={busy}>Farkı stoka uygula</button>
          </DraftForm>}
      </div>
    </section>}
  </div>;
}

function PieceList({ title, rows }: { title: string; rows: CountRow[] }) {
  return <details className={styles.record}>
    <summary>{title} <span className={panel.counter}>{rows.length}</span></summary>
    <div className={panel.tableArea} role="region" aria-label={`${title} tablosu`} tabIndex={0}><table className={panel.table} aria-label={title}>
      <thead><tr><th>Barkod</th><th>Ürün</th><th>Kayıttaki durum</th></tr></thead>
      <tbody>{rows.length ? rows.map(row => <tr key={row.barcode}>
        <th scope="row">{row.barcode}</th><td>{row.name}</td><td>{pieceState[row.state]}</td>
      </tr>) : <tr><td colSpan={3}>Parça yok.</td></tr>}</tbody>
    </table></div>
  </details>;
}
