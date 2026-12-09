"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode,
} from "react";
import { PanelNav } from "./panel-nav";
import styles from "./panel.module.css";

type Branch = { id: string; slug: string; canManagePriceRule: boolean };
export type ManageableBusiness = { id: string; label: string };
type ActiveSession = { kind: "active"; branches: Branch[]; manageableBusinesses: ManageableBusiness[]; deadline: number };
type Session = ActiveSession | { kind: "loading" | "signedOut" | "expired" | "error" };

const BranchContext = createContext<{
  branch: Branch; manageableBusinesses: ManageableBusiness[]; expire: () => void; refreshSession: () => void;
} | null>(null);

export function usePanelBranch() {
  const context = useContext(BranchContext);
  if (!context) throw new Error("Panel branch missing");
  return context;
}

const loginErrors: Record<string, string> = {
  yapilandirma: "Kimlik sağlayıcısı henüz yapılandırılmamış.",
  baglanti: "Giriş hizmetine ulaşılamadı. Tekrar deneyin.",
  gecersiz: "Giriş doğrulanamadı. Kimlik sağlayıcısından tekrar giriş yapın.",
};
const branchStorage = "bilsoft-panel-branch";

export function PanelSession({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const query = useSearchParams();
  const reportQuery = pathname === "/panel/raporlar" ? query.toString() : "";
  const requestedBranch = pathname === "/panel/raporlar" ? query.get("sube") : null;
  const [leavingQuery, setLeavingQuery] = useState<string>();
  const [session, setSession] = useState<Session>({ kind: "loading" });
  const [selected, select] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  const clear = useCallback((kind: "signedOut" | "expired") => {
    request.current?.abort();
    sessionStorage.removeItem(branchStorage);
    select("");
    setSession({ kind });
  }, []);

  const expire = useCallback(() => clear("expired"), [clear]);

  const refreshSession = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const started = performance.now();
    try {
      const response = await fetch("/api/panel/session", {
        cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        sessionStorage.removeItem(branchStorage);
        select("");
        setSession((current) => ({ kind: current.kind === "active" || current.kind === "expired" ? "expired" : "signedOut" }));
        return;
      }
      if (!response.ok) throw new Error("Session unavailable");
      const { branches, manageableBusinesses, expiresInMs } = await response.json() as {
        branches: Branch[]; manageableBusinesses: ManageableBusiness[]; expiresInMs: number;
      };
      if (controller.signal.aborted) return;
      const deadline = started + expiresInMs;
      if (deadline <= performance.now()) {
        expire();
        return;
      }
      setSession({ kind: "active", branches, manageableBusinesses, deadline });
    } catch {
      if (!controller.signal.aborted) setSession({ kind: "error" });
    }
  }, [expire]);

  useEffect(() => {
    select(sessionStorage.getItem(branchStorage) ?? "");
    void refreshSession();
    function restore(event: PageTransitionEvent) {
      if (event.persisted) {
        setSession({ kind: "loading" });
        void refreshSession();
      }
    }

    if (typeof BroadcastChannel !== "undefined") {
      const broadcast = new BroadcastChannel("bilsoft-panel-session");
      channel.current = broadcast;
      broadcast.onmessage = (event) => {
        if (event.data === "signedOut") clear("signedOut");
      };
    }
    window.addEventListener("pageshow", restore);
    return () => {
      request.current?.abort();
      channel.current?.close();
      channel.current = null;
      window.removeEventListener("pageshow", restore);
    };
  }, [clear, refreshSession]);

  const deadline = session.kind === "active" ? session.deadline : null;
  useEffect(() => {
    if (deadline === null) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (performance.now() >= deadline) expire();
      else void refreshSession();
    };
    // Recheck the clock on wakes and avoid overflowing the browser timer on long sessions.
    let timer: number;
    const expireWhenDue = () => {
      const remaining = deadline - performance.now();
      if (remaining <= 0) expire();
      else timer = window.setTimeout(expireWhenDue, Math.min(remaining, 2_147_483_647));
    };
    expireWhenDue();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [deadline, expire, refreshSession]);

  async function logout() {
    setLogoutError(false);
    setLoggingOut(true);
    request.current?.abort();
    try {
      const response = await fetch("/api/panel/logout", {
        method: "POST", signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error("Logout unavailable");
      clear("signedOut");
      channel.current?.postMessage("signedOut");
    } catch {
      setLogoutError(true);
    } finally {
      setLoggingOut(false);
    }
  }

  const reportBranch = leavingQuery !== reportQuery && session.kind === "active"
    ? session.branches.find(({ id }) => id === requestedBranch) : undefined;
  const reportBranchId = reportBranch?.id;
  useEffect(() => {
    if (reportBranchId) {
      sessionStorage.setItem(branchStorage, reportBranchId);
      select(reportBranchId);
    }
  }, [reportBranchId]);
  useEffect(() => {
    if (leavingQuery !== undefined && leavingQuery !== reportQuery) setLeavingQuery(undefined);
  }, [leavingQuery, reportQuery]);

  if (session.kind !== "active") {
    const loginError = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("oturum");
    return (
      <div className={styles.shell}>
        <main className={styles.signIn}>
          <h1 className={styles.title}>Tezgâh paneli</h1>
          {session.kind === "loading" ? <p role="status">Oturum denetleniyor…</p> : (
            <>
              {session.kind === "error" ? (
                <>
                  <p role="alert">Oturum hizmetine ulaşılamadı.</p>
                  <button className={styles.primaryButton} type="button" onClick={refreshSession}>Tekrar dene</button>
                </>
              ) : (
                <>
                  <p role={session.kind === "expired" || loginError ? "alert" : undefined}>
                    {session.kind === "expired" ? "Oturumunuz sona erdi. Devam etmek için yeniden giriş yapın." :
                      (loginError && Object.hasOwn(loginErrors, loginError) ? loginErrors[loginError] : "Devam etmek için giriş yapın.")}
                  </p>
                  <a className={styles.primaryButton} href={`/api/panel/login?returnTo=${encodeURIComponent(reportQuery ? `${pathname}?${reportQuery}` : pathname)}`}>
                    {session.kind === "expired" ? "Yeniden giriş yap" : "Giriş yap"}
                  </a>
                </>
              )}
            </>
          )}
        </main>
      </div>
    );
  }

  const branch = reportBranch ?? session.branches.find(({ id }) => id === selected) ?? session.branches[0];

  return (
    <div className={styles.shell}>
      <a className={styles.skipLink} href="#panel-content">İçeriğe geç</a>
      <aside className={styles.sidebar} aria-label="Panel menüsü">
        <Link className={styles.brand} href="/panel" aria-label="Bilsoft Kuyumculuk paneli">
          <span className={styles.brandMark} aria-hidden="true"><span /></span>
          <span className={styles.brandName}>Bilsoft <span className={styles.brandSuffix}>Kuyumculuk</span></span>
        </Link>
        {branch && (
          <>
            <div className={styles.branchField}>
              <label htmlFor="panel-branch">Şube</label>
              <select id="panel-branch" value={branch.id} onChange={(event) => {
                const id = event.target.value;
                if (!session.branches.some((allowed) => allowed.id === id)) return;
                sessionStorage.setItem(branchStorage, id);
                select(id);
                if (reportQuery) setLeavingQuery(reportQuery);
                if (window.location.search || window.location.hash) router.replace(pathname, { scroll: false });
              }}>
                {session.branches.map(({ id, slug }) => <option key={id} value={id}>{slug}</option>)}
              </select>
            </div>
            <PanelNav canManageUsers={session.manageableBusinesses.length > 0} />
          </>
        )}
        <div className={styles.sessionActions}>
          <button className={styles.secondaryButton} type="button" disabled={loggingOut} onClick={logout}>Çıkış yap</button>
          {logoutError && <p className={styles.error} role="alert">Çıkış tamamlanamadı. Tekrar deneyin.</p>}
        </div>
      </aside>
      <main className={styles.main} id="panel-content" tabIndex={-1}>
        {branch ? (
          <BranchContext.Provider key={branch.id} value={{ branch, manageableBusinesses: session.manageableBusinesses, expire, refreshSession }}>
            {children}
          </BranchContext.Provider>
        ) : (
          <>
            <h1 className={styles.title}>Şube erişimi</h1>
            <p>Bu hesaba bağlı şube bulunamadı.</p>
          </>
        )}
      </main>
    </div>
  );
}
