"use client";

import { useDraftState } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useEffect, useRef, useState } from "react";
import { usePanelBranch } from "../panel-session";
import styles from "../panel.module.css";
import css from "./access.module.css";

const errors: Record<string, string> = {
  last_admin: "Son etkin İşletme Yöneticisinin erişimi kaldırılamaz.",
  conflict: "Kullanıcı sürümü değişti. Güncel listeden yeniden deneyin.",
  disabled: "Bu hesabın erişimi kaldırılmış.",
  not_found: "Bu kullanıcı için yönetim erişiminiz yok.",
};

type Member = {
  id: string;
  email: string | null;
  subject: string;
  status: "active" | "disabled";
  businessAdmin: boolean;
  version: number;
  branches: string[];
};

type Action = "grant" | "disable";

export function UserDirectory() {
  const { manageableBusinesses } = usePanelBranch();
  const [selected, select] = useDraftState("user-directory.selected", "");
  const business = manageableBusinesses.find((scope) => scope.id === selected) ?? manageableBusinesses[0];
  if (!business) return <p>Bu ekran İşletme Yöneticisi rolüyle açılır.</p>;
  return (
    <>
      {manageableBusinesses.length > 1 && (
        <div className={css.field}>
          <label htmlFor="access-business">İşletme</label>
          <select id="access-business" value={business.id} onChange={(event) => select(event.target.value)}>
            {manageableBusinesses.map((scope) => <option key={scope.id} value={scope.id}>{scope.label}</option>)}
          </select>
        </div>
      )}
      <BusinessUsers key={business.id} businessId={business.id} />
    </>
  );
}

function BusinessUsers({ businessId }: { businessId: string }) {
  const { expire, refreshSession } = usePanelBranch();
  const endpoint = `/api/panel/access/businesses/${businessId}`;
  const [users, setUsers] = useState<Member[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const write = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState<{ member: Member; action: Action } | null>(null);
  const reload = () => setRevision((value) => value + 1);

  useEffect(() => () => write.current?.abort(), []);
  useEffect(() => {
    if (pending && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [pending]);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch(endpoint, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) return expire();
        if (!response.ok) {
          setUsers(null);
          setMessage({ error: true, text: response.status === 404 ? errors.not_found : "Kullanıcı listesi alınamadı." });
          return;
        }
        const body: { users: Member[] } = await response.json();
        if (!controller.signal.aborted) setUsers(body.users);
      } catch {
        if (!controller.signal.aborted) setMessage({ error: true, text: "Kullanıcı listesi alınamadı." });
      }
    }

    void read();
    return () => controller.abort();
  }, [endpoint, expire, revision]);

  async function save(member: Member, action: Action) {
    const controller = new AbortController();
    write.current = controller;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`${endpoint}/users/${member.id}/${action}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: member.version }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) return expire();
      if (!response.ok) {
        const { status } = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        setMessage({ error: true, text: errors[status] ?? "Kullanıcı değişikliği kaydedilemedi." });
        if (response.status === 409) reload();
        return;
      }
      setMessage({ error: false, text: action === "grant" ? "İşletme Yöneticisi rolü atandı." : "Kullanıcı erişimi kaldırıldı." });
      reload();
      refreshSession();
    } catch {
      if (!controller.signal.aborted) {
        setMessage({ error: true, text: "Yanıt alınamadı. Güncel kullanıcı listesini kontrol edin." });
        reload();
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const adminCount = users?.filter((member) => member.businessAdmin && member.status === "active").length ?? 0;

  return (
    <section className={styles.ruleBoard} aria-labelledby="users-title">
      <h2 id="users-title">İşletme kullanıcıları</h2>
      {message && <PanelNotice guidance="Kullanıcının şubesini ve rolünü kontrol edin. Yetki gerekiyorsa işletme yöneticisine başvurun."
        className={message.error ? styles.error : styles.hint}
        occurrence={message} role={message.error ? "alert" : "status"}>{message.text}</PanelNotice>}

      {users ? (
        <div className={styles.tableArea} role="region" aria-label="Kullanıcı listesi" tabIndex={0}>
          <table className={`${styles.table} ${css.table}`}>
            <thead><tr><th scope="col">Kullanıcı</th><th scope="col">Rol ve şubeler</th>
              <th scope="col">Durum</th><th scope="col">İşlemler</th></tr></thead>
            <tbody>
              {users.map((member) => (
                <tr key={member.id} data-user={member.id}>
                  <th scope="row">{member.email ?? member.subject}</th>
                  <td>
                    <b>{member.businessAdmin ? "İşletme Yöneticisi" : "Şube kullanıcısı"}</b>
                    <small>{member.branches.join(", ") || "—"}</small>
                  </td>
                  <td><span className={css.status} data-status={member.status}>{member.status === "active" ? "Aktif" : "Devre dışı"}</span></td>
                  <td>
                    {member.status === "active" && (
                      <div className={css.actions}>
                        {!member.businessAdmin && (
                          <button type="button" className={styles.secondaryButton} disabled={busy}
                            onClick={() => setPending({ member, action: "grant" })}>Yönetici yap</button>
                        )}
                        {(!member.businessAdmin || adminCount > 1) ? (
                          <button type="button" className={styles.secondaryButton} disabled={busy}
                            onClick={() => setPending({ member, action: "disable" })}>Erişimi kaldır</button>
                        ) : <small>Son etkin İşletme Yöneticisi</small>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : message ? (
        <button type="button" className={styles.secondaryButton} onClick={() => { setMessage(null); reload(); }}>Tekrar dene</button>
      ) : <p role="status">Kullanıcılar yükleniyor…</p>}
      <dialog ref={dialog} className={css.confirm} aria-labelledby="access-confirm-title"
        aria-describedby="access-confirm-account" onClose={(event) => {
          if (!event.currentTarget.open) setPending(null);
        }}>
        {pending && <>
          <h3 id="access-confirm-title">{pending.action === "grant" ? "İşletme Yöneticisi rolü ata" : "Erişimi kaldır"}</h3>
          <p id="access-confirm-account"><strong>{pending.member.email ?? pending.member.subject}</strong>
            {pending.member.branches.length > 0 && <small>{pending.member.branches.join(", ")}</small>}
          </p>
          <form method="dialog" className={css.actions}>
            <button className={styles.secondaryButton} autoFocus>Vazgeç</button>
            <button className={styles.primaryButton} disabled={busy} type="button" onClick={() => {
              dialog.current?.close();
              void save(pending.member, pending.action);
            }}>{pending.action === "grant" ? "Rolü ata" : "Erişimi kaldırmayı onayla"}</button>
          </form>
        </>}
      </dialog>
    </section>
  );
}
