"use client";

import { useDraftState, DraftForm } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useEffect, useRef, useState } from "react";
import { decimalText } from "../decimal-text";
import panel from "../panel.module.css";
import styles from "./ops.module.css";
import { field, problem, stamp, transferStatus, useStockOperation,
  type Access, type Branch, type TransferHeader, type TransferView } from "./stock-ops-api";

export function TransferDesk({ access, branch, initial }: { access: Access; branch: string; initial?: { source: string; id: string } }) {
  const { request, run, busy, notice, setNotice } = useStockOperation();
  const [items, setItems] = useState<TransferHeader[]>();
  const [targets, setTargets] = useState<Branch[]>([]);
  const [codes, setCodes] = useDraftState<string[]>("transfers.codes", [],
    v => Array.isArray(v) && v.every(x => typeof x === "string"));
  const [target, setTarget] = useDraftState("transfers.target", "");
  const [view, setView] = useState<TransferView>();
  const draftRequest = useRef<{ key: string; id: string } | undefined>(undefined);
  const [last, remember] = useDraftState("transfers.selected", "");
  const [restored] = useState(last);
  const initialSource = initial?.source;
  const initialId = initial?.id;
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    Promise.all([request<TransferHeader[]>("/transfers", signal),
      access.canManageStock ? request<Branch[]>("/transfer-targets", signal) : []]).then(async ([headers, available]) => {
      if (signal.aborted) return;
      setItems(headers);
      setTargets(available);
      const selected = headers.find(h => `${h.source.id}/${h.id}` === restored) ?? headers[0];
      const preferred = initialSource && initialId ? { source: initialSource, id: initialId } :
        selected && { source: selected.source.id, id: selected.id };
      if (preferred) {
        const record = await request<TransferView>(`/transfers/${preferred.source}/${preferred.id}`, signal);
        if (!signal.aborted) setView(record);
      }
    }).catch(error => { if (!signal.aborted) setNotice({ text: problem(error), error: true }); });
    return () => controller.abort();
  }, [request, access.canManageStock, initialSource, initialId, restored, setNotice]);

  function save(next: TransferView) {
    setView(next);
    setItems(previous => [next.header, ...(previous ?? []).filter(item => item.id !== next.header.id || item.source.id !== next.header.source.id)]);
  }

  const transfer = view?.header;
  useEffect(() => {
    if (transfer && !initialId) remember(`${transfer.source.id}/${transfer.id}`);
  }, [transfer, initialId, remember]);
  const isSource = transfer?.source.id === branch;
  const canSend = access.canManageStock && isSource && transfer?.status === "draft";
  const canReceive = access.canManageStock && !isSource && transfer?.status === "sent";

  return <div className={panel.stack}>
    {notice && <PanelNotice guidance="Kaynak ve hedef şubeyi, ardından parçanın transfer durumunu kontrol edin."
      occurrence={notice} role={notice.error || notice.warning ? "alert" : "status"} className={notice.error ? panel.error : notice.warning ? styles.warning : undefined}>{notice.text}</PanelNotice>}
    {access.canManageStock && <section className={panel.surface}>
      <header className={panel.sectionBar}><h2>Yeni transfer taslağı</h2></header>
      <div className={styles.body}>
        {targets.length > 0 ? <>
          <div className={styles.form}><label>Hedef şube<select value={target} onChange={event => setTarget(event.target.value)} disabled={busy}>
            <option value="">Hedef seçin</option>{targets.map(item => <option key={item.id} value={item.id}>{item.slug}</option>)}
          </select></label></div>
          <DraftForm draftKey="transfers.barcode" fields="barcode" aria-label="Transfer barkodu ekle" className={styles.form} onSubmit={event => {
            event.preventDefault();
            const code = field(new FormData(event.currentTarget), "barcode").toUpperCase();
            if (!/^BK-D[0-9]{6}(?:[0-9]{2}){0,3}$/.test(code)) { setNotice({ text: "Barkod biçimi geçersiz.", error: true }); return; }
            if (codes.includes(code)) { setNotice({ text: "Barkod taslağa zaten eklendi.", warning: true }); return; }
            setCodes([...codes, code]);
            event.currentTarget.reset();
            setNotice(undefined);
          }}>
            <label>Kaynak parça barkodu<input name="barcode" autoComplete="off" required maxLength={16} disabled={busy} /></label>
            <button className={panel.secondaryButton} disabled={busy || codes.length >= 100}>Barkodu ekle</button>
          </DraftForm>
          {codes.length > 0 && <ul className={styles.queue}>{codes.map(code => <li key={code}>
            {code} <button type="button" className={panel.textButton} disabled={busy}
              onClick={() => setCodes(codes.filter(item => item !== code))}>Kaldır</button>
          </li>)}</ul>}
          <div className={styles.menu}><button className={panel.primaryButton} disabled={busy || !target || !codes.length} type="button"
            onClick={() => void run(async signal => {
              const key = JSON.stringify([target, codes]);
              const id = draftRequest.current?.key === key ? draftRequest.current.id : crypto.randomUUID();
              draftRequest.current = { key, id };
              save(await request<TransferView>("/transfers", signal, { requestId: id, target, barcodes: codes }));
              draftRequest.current = undefined;
              setCodes([]);
              setTarget("");
              setNotice({ text: "Transfer taslağı kaydedildi." });
            })}>Taslağı kaydet</button></div>
        </> : <p>Aynı işletmede transfer yetkisi olan hedef şube bulunamadı.</p>}
      </div>
    </section>}
    <section className={panel.surface} aria-label="Transfer belgeleri">
      <header className={panel.sectionBar}><h2>Transfer belgeleri</h2></header>
      <div className={styles.body}>
        {!items && !notice && <p role="status">Transferler yükleniyor…</p>}
        {items?.length === 0 && <p>Bu şubede transfer belgesi yok.</p>}
        {items && items.length > 0 && <div className={styles.form}><label>Transfer belgesi<select disabled={busy}
          value={transfer ? `${transfer.source.id}/${transfer.id}` : ""} onChange={event => {
            const key = event.target.value;
            if (key) void run(async signal => setView(await request<TransferView>(`/transfers/${key}`, signal)));
          }}><option value="">Belge seçin</option>{items.map(item => <option key={`${item.source.id}/${item.id}`}
            value={`${item.source.id}/${item.id}`}>{item.source.slug} → {item.target.slug} · {transferStatus[item.status]} · {stamp(item.createdAt)}</option>)}
          </select></label></div>}
        {transfer && view && <div className={styles.transferDetail}>
          <h3>{transfer.source.slug} → {transfer.target.slug} · {transferStatus[transfer.status]}</h3>
          <dl className={styles.metrics}>
            <div><dt>Kaynak şube</dt><dd>{transfer.source.slug}</dd></div>
            <div><dt>Hedef şube</dt><dd>{transfer.target.slug}</dd></div>
            <div><dt>Taslak</dt><dd>{stamp(transfer.createdAt)} · {transfer.createdBy}</dd></div>
            <div><dt>Gönderim</dt><dd>{transfer.sentAt ? `${stamp(transfer.sentAt)} · ${transfer.sentBy}` : "Gönderim bekliyor"}</dd></div>
            <div><dt>Teslim alma</dt><dd>{transfer.receivedAt ? `${stamp(transfer.receivedAt)} · ${transfer.receivedBy}` : "Teslim bekliyor"}</dd></div>
          </dl>
          <div className={panel.tableArea} role="region" aria-label="Transfer parçaları tablosu" tabIndex={0}><table className={panel.table} aria-label="Transfer parçaları">
            <thead><tr><th>Barkod</th><th>Ürün</th><th>Fiziksel / metal</th><th>Milyem</th></tr></thead>
            <tbody>{view.pieces.map(piece => <tr key={piece.barcode}>
              <th scope="row">{piece.barcode}</th><td>{piece.name} · {piece.sku}</td>
              <td>{decimalText(piece.physicalGrams, "g")} / {decimalText(piece.metalGrams, "g")}</td><td>{piece.fineness}</td>
            </tr>)}</tbody>
          </table></div>
          {(canSend || canReceive) && <div className={styles.menu}>
            <button className={panel.primaryButton} type="button" disabled={busy} onClick={() => void run(async signal => {
              const path = canSend ? "send" : "receive";
              save(await request<TransferView>(`/transfers/${transfer.source.id}/${transfer.id}/${path}`, signal, {}));
              setNotice({ text: canSend ? "Transfer gönderildi." : "Transfer teslim alındı." });
            })}>{canSend ? "Transferi gönder" : "Transferi teslim al"}</button>
          </div>}
        </div>}
      </div>
    </section>
  </div>;
}
