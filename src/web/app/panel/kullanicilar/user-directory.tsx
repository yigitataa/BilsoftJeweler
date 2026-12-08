"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { usePanelBranch, type ManageableBusiness } from "../panel-session";
import styles from "../panel.module.css";
import css from "./access.module.css";

const roles = [
  ["SALES_CASH", "Satış ve Kasa"],
  ["STOCK", "Stok"],
  ["PRICING", "Fiyat Yönetimi"],
  ["VIEWER", "Salt Okuma"],
] as const;
const roleNames: Record<string, string> = { ...Object.fromEntries(roles), LEGACY: "Önceki işlem izinleri" };
const statusNames = { active: "Aktif", pending: "Davet bekliyor", disabled: "Devre dışı", expired: "Davet süresi doldu" };
const dateFormat = new Intl.DateTimeFormat("tr-TR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Istanbul" });
const errors: Record<string, string> = {
  last_admin: "Son etkin İşletme Yöneticisinin erişimi kaldırılamaz veya rolü değiştirilemez.",
  conflict: "Kullanıcı sürümü değişti. Listeyi yenileyip yeniden düzenleyin.",
  email_exists: "Bu e-posta işletmede kayıtlı. Bekleyen davetin kodunu listeden yenileyebilirsiniz.",
  disabled: "Bu hesabın erişimi kaldırılmış.",
  not_found: "Bu kullanıcı veya şube için yönetim erişiminiz yok.",
};
const provisioning: Record<string, string> = {
  application_invite: "Kullanıcı mevcut veya yeni doğrulanmış sağlayıcı hesabıyla panele giriş yapabilir.",
  provider_processed: "Kimlik sağlayıcısı davet isteğini işledi. Kullanıcı doğrulanmış hesabıyla panele giriş yapabilir.",
  provider_unavailable: "Sağlayıcı hesap oluşturma isteğini tamamlayamadı. Uygulama daveti hazır.",
};

type Assignment = { branchId: string; roles: string[] };
type Branch = { id: string; slug: string };
type Member = {
  id: string;
  email: string | null;
  subject: string | null;
  status: keyof typeof statusNames;
  businessAdmin: boolean;
  version: number;
  invitationExpiresAt: string | null;
  assignments: Assignment[];
};
type Directory = { branches: Branch[]; users: Member[] };
type Draft = { member?: Member; email: string; businessAdmin: boolean; assignments: Assignment[] };
type Invitation = { code: string; provisioning: string; invitationExpiresAt: string };

export function UserDirectory() {
  const { manageableBusinesses } = usePanelBranch();
  const [selected, select] = useState("");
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
      <BusinessUsers key={business.id} business={business} />
    </>
  );
}

function BusinessUsers({ business }: { business: ManageableBusiness }) {
  const { expire, refreshSession } = usePanelBranch();
  const endpoint = `/api/panel/access/businesses/${business.id}`;
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const write = useRef<AbortController | null>(null);
  const reload = () => setRevision((value) => value + 1);

  useEffect(() => () => write.current?.abort(), []);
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
          setDirectory(null);
          setMessage({ error: true, text: response.status === 404 ? errors.not_found : "Kullanıcı listesi alınamadı." });
          return;
        }
        const body: Directory = await response.json();
        if (!controller.signal.aborted) setDirectory(body);
      } catch {
        if (!controller.signal.aborted) setMessage({ error: true, text: "Kullanıcı listesi alınamadı." });
      }
    }

    void read();
    return () => controller.abort();
  }, [endpoint, expire, revision]);

  function edit(member?: Member) {
    setMessage(null);
    setInvitation(null);
    setDraft({
      member, email: member?.email ?? "", businessAdmin: member?.businessAdmin ?? false,
      assignments: member?.assignments.flatMap((grant) => {
        const branchRoles = grant.roles.filter((role) => role !== "LEGACY");
        return branchRoles.length ? [{ ...grant, roles: branchRoles }] : [];
      }) ?? [],
    });
  }

  function toggleBranchRole(branchId: string, role: string) {
    setDraft((value) => {
      if (!value) return value;
      const assigned = value.assignments.find((grant) => grant.branchId === branchId)?.roles ?? [];
      const updated = assigned.includes(role) ? assigned.filter((item) => item !== role) : [...assigned, role];
      return {
        ...value, assignments: [
          ...value.assignments.filter((grant) => grant.branchId !== branchId),
          ...(updated.length ? [{ branchId, roles: updated }] : []),
        ],
      };
    });
  }

  async function save(method: "POST" | "PUT", path: string, data: object, changesActiveAccess = false) {
    const controller = new AbortController();
    write.current = controller;
    setBusy(true);
    setInvitation(null);
    setMessage(null);
    try {
      const response = await fetch(endpoint + path, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) return expire();
      const text = await response.text();
      const result = text ? JSON.parse(text) : {};
      if (!response.ok) {
        setMessage({ error: true, text: errors[result.status] ??
          (response.status === 400 ? "E-posta, şube seçimi veya roller geçersiz." : "Kullanıcı değişikliği kaydedilemedi.") });
        if (response.status === 409) reload();
        return;
      }
      if (result.code) {
        setInvitation({ code: result.code, provisioning: result.provisioning,
          invitationExpiresAt: result.user.invitationExpiresAt });
      }
      setDraft(null);
      setMessage({ error: false, text: result.code ? "Davet kodu hazır." : "Kullanıcı erişimi güncellendi." });
      reload();
      if (changesActiveAccess) refreshSession();
    } catch {
      if (!controller.signal.aborted) {
        setMessage({ error: true, text: "Yanıt alınamadı. Kullanıcı listesini güncelleyin." });
        reload();
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || busy) return;
    const access = { businessAdmin: draft.businessAdmin, assignments: draft.businessAdmin ? [] : draft.assignments };
    if (!access.businessAdmin && access.assignments.length === 0) {
      setMessage({ error: true, text: "En az bir şubede rol seçin." });
      return;
    }
    if (draft.member) {
      void save("PUT", `/users/${draft.member.id}`, { expectedVersion: draft.member.version, access },
        draft.member.status === "active");
    } else {
      void save("POST", "/invitations", { email: draft.email, access });
    }
  }

  return (
    <section className={styles.ruleBoard} aria-labelledby="users-title">
      <div className={css.heading}>
        <h2 id="users-title">İşletme kullanıcıları</h2>
        {directory && <button className={styles.primaryButton} type="button" disabled={busy} onClick={() => edit()}>
          Kullanıcı davet et
        </button>}
      </div>
      {message && <p className={message.error ? styles.error : styles.hint}
        role={message.error ? "alert" : "status"}>{message.text}</p>}

      {draft && directory && (
        <form className={css.form} onSubmit={submit}>
          <h3>{draft.member ? "Şube ve rolleri düzenle" : "Yeni kullanıcı daveti"}</h3>
          {draft.member ? <p>{draft.email || draft.member.subject}</p> : (
            <div className={css.field}>
              <label htmlFor="invite-email">Davet e-postası</label>
              <input id="invite-email" type="email" value={draft.email} required maxLength={254} disabled={busy}
                onChange={(event) => setDraft({ ...draft, email: event.target.value })} />
            </div>
          )}
          <label className={css.check}>
            <input type="checkbox" checked={draft.businessAdmin} disabled={busy}
              onChange={(event) => setDraft({ ...draft, businessAdmin: event.target.checked })} />
            İşletme Yöneticisi
          </label>
          {draft.businessAdmin ? <p>Tüm işletme şubelerinde işlem izinleri ve kullanıcı yönetimi.</p> : (
            <div className={css.grants}>
              {directory.branches.map((branch) => (
                <fieldset key={branch.id} disabled={busy}>
                  <legend>{branch.slug}</legend>
                  {roles.map(([role, name]) => (
                    <label className={css.check} key={role}>
                      <input type="checkbox" aria-label={`${branch.slug} · ${name}`}
                        checked={draft.assignments.some((grant) => grant.branchId === branch.id && grant.roles.includes(role))}
                        onChange={() => toggleBranchRole(branch.id, role)} />
                      {name}
                    </label>
                  ))}
                </fieldset>
              ))}
            </div>
          )}
          {draft.member?.assignments.some((grant) => grant.roles.includes("LEGACY")) && (
            <p>Kaydettiğiniz şube ve roller önceki işlem izinlerinin yerini alır.</p>
          )}
          <div className={css.actions}>
            <button className={styles.primaryButton} type="submit" disabled={busy}>
              {draft.member ? "Rolleri kaydet" : "Daveti oluştur"}
            </button>
            <button className={styles.secondaryButton} type="button" disabled={busy} onClick={() => setDraft(null)}>İptal</button>
          </div>
        </form>
      )}

      {invitation && (
        <div className={css.invitation}>
          <label htmlFor="issued-code">Tek kullanımlık davet kodu</label>
          <input id="issued-code" readOnly value={invitation.code} onFocus={(event) => event.target.select()} />
          <p>Geçerlilik sonu {dateFormat.format(new Date(invitation.invitationExpiresAt))} TSİ</p>
          <p>{provisioning[invitation.provisioning]} Kodu davet edilen kişiye iletin.</p>
          <button className={styles.secondaryButton} type="button" onClick={() => setInvitation(null)}>Kodu gizle</button>
        </div>
      )}

      {directory ? (
        <div className={css.tableArea}>
          <table className={css.table}>
            <thead><tr><th scope="col">Kullanıcı</th><th scope="col">Şube ve roller</th>
              <th scope="col">Durum</th><th scope="col">İşlemler</th></tr></thead>
            <tbody>
              {directory.users.map((member) => (
                <tr key={member.id} data-user={member.id}>
                  <th scope="row">{member.email ?? member.subject}</th>
                  <td>
                    {member.businessAdmin ? (
                      <><b>İşletme Yöneticisi</b><small>{directory.branches.map((branch) => branch.slug).join(", ")}</small></>
                    ) : member.assignments.map((grant) => (
                      <div key={grant.branchId} className={css.branchRoles}>
                        <b>{directory.branches.find((branch) => branch.id === grant.branchId)?.slug}</b>
                        <small>{grant.roles.map((role) => roleNames[role]).join(", ")}</small>
                      </div>
                    ))}
                  </td>
                  <td>{statusNames[member.status]}</td>
                  <td>
                    {member.status !== "disabled" && (
                      <div className={css.actions}>
                        <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => edit(member)}>
                          Rolleri düzenle
                        </button>
                        {(member.status === "pending" || member.status === "expired") && (
                          <button type="button" className={styles.secondaryButton} disabled={busy}
                            onClick={() => void save("POST", `/users/${member.id}/renew`, { expectedVersion: member.version })}>
                            Davet kodunu yenile
                          </button>
                        )}
                        <button type="button" className={styles.secondaryButton} disabled={busy}
                          onClick={() => void save("POST", `/users/${member.id}/disable`,
                            { expectedVersion: member.version }, member.status === "active")}>
                          Erişimi kaldır
                        </button>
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
    </section>
  );
}
