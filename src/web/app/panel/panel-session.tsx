"use client";

import { DraftScope } from "./panel-drafts";
import { PanelNotice } from "./panel-notice";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode,
} from "react";
import { PanelNav } from "./panel-nav";
import { PanelBrandMark } from "./panel-brand";
import { PanelSignIn } from "./panel-sign-in";
import styles from "./panel.module.css";

type Branch = { id: string; slug: string; canManagePriceRule: boolean };
export type ManageableBusiness = { id: string; label: string };
type ActiveSession = { kind: "active"; draftOwner: string; branches: Branch[]; manageableBusinesses: ManageableBusiness[]; deadline: number };
type Session = ActiveSession | { kind: "loading" | "signedOut" | "expired" | "error" };

const BranchContext = createContext<{
  branch: Branch; manageableBusinesses: ManageableBusiness[]; expire: () => void; refreshSession: () => void;
} | null>(null);

export function usePanelBranch() {
  const context = useContext(BranchContext);
  if (!context) throw new Error("Panel branch missing");
  return context;
}

const branchStorage = "bilsoft-panel-branch";
function rememberBranch(id?: string) {
  try {
    if (id) sessionStorage.setItem(branchStorage, id);
    else sessionStorage.removeItem(branchStorage);
  } catch { /* The active selection is also held in React state. */ }
}

export function PanelSession({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const query = useSearchParams();
  const locationKey = `${pathname}?${query}`;
  const requestedBranch = query.get("sube");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const branchField = useRef<HTMLSelectElement>(null);
  const logoutButton = useRef<HTMLButtonElement>(null);
  const [leavingQuery, setLeavingQuery] = useState<string>();
  const [session, setSession] = useState<Session>({ kind: "loading" });
  const [demoCredentials, setDemoCredentials] = useState(false);
  const [selected, select] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  function closeMenu() {
    if (!menuOpen) return;
    setMenuOpen(false);
    menuButton.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (menuOpen) (branchField.current ?? logoutButton.current)?.focus();
  }, [menuOpen]);

  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 48rem)");
    function reset() { setMenuOpen(false); }
    mobile.addEventListener("change", reset);
    return () => mobile.removeEventListener("change", reset);
  }, []);

  const clear = useCallback((kind: "signedOut" | "expired") => {
    request.current?.abort();
    rememberBranch();
    select("");
    setMenuOpen(false);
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
      if (!response.ok && response.status !== 401) throw new Error("Session unavailable");
      const { demoCredentials, draftOwner, branches, manageableBusinesses, expiresInMs } = await response.json() as {
        demoCredentials?: boolean; draftOwner: string; branches: Branch[]; manageableBusinesses: ManageableBusiness[]; expiresInMs: number;
      };
      if (controller.signal.aborted) return;
      setDemoCredentials(demoCredentials === true);
      if (response.status === 401) {
        rememberBranch();
        select("");
        setSession((current) => ({ kind: current.kind === "active" || current.kind === "expired" ? "expired" : "signedOut" }));
        return;
      }
      const deadline = started + expiresInMs;
      if (deadline <= performance.now()) {
        expire();
        return;
      }
      setSession({ kind: "active", draftOwner, branches, manageableBusinesses, deadline });
    } catch {
      if (!controller.signal.aborted) setSession({ kind: "error" });
    }
  }, [expire]);

  useEffect(() => {
    try { select(sessionStorage.getItem(branchStorage) ?? ""); } catch { select(""); }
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

  const linkedBranch = leavingQuery !== locationKey && session.kind === "active"
    ? session.branches.find(({ id }) => id === requestedBranch) : undefined;
  const linkedBranchId = linkedBranch?.id;
  useEffect(() => {
    if (linkedBranchId) {
      rememberBranch(linkedBranchId);
      select(linkedBranchId);
    }
  }, [linkedBranchId]);
  useEffect(() => {
    if (leavingQuery !== undefined && leavingQuery !== locationKey) setLeavingQuery(undefined);
  }, [leavingQuery, locationKey]);

  if (session.kind === "loading") return <PanelSignIn state="loading" />;
  if (session.kind === "error") return <PanelSignIn state="error" onRetry={refreshSession} />;
  if (session.kind !== "active") {
    const returnQuery = new URLSearchParams(pathname === "/panel/raporlar" ? query.toString() : "");
    returnQuery.delete("oturum");
    const returnTo = returnQuery.size ? `${pathname}?${returnQuery}` : pathname;
    return (
      <PanelSignIn
        state={session.kind}
        demoCredentials={demoCredentials}
        href={`/api/panel/login?returnTo=${encodeURIComponent(returnTo)}`}
        loginError={query.get("oturum")}
      />
    );
  }

  const branch = linkedBranch ?? session.branches.find(({ id }) => id === selected) ?? session.branches[0];
  const pilot = pathname === "/panel" || pathname === "/panel/satis";

  return (
    <div className={styles.shell}>
      <a className={styles.skipLink} href="#panel-content">İçeriğe geç</a>
      <div className={styles.navigation}
        onKeyDown={(event) => {
          if (event.key === "Escape" && menuOpen) {
            event.preventDefault();
            closeMenu();
          }
        }}
        onBlur={(event) => {
          if (menuOpen && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
        }}>
        <header className={styles.mobileBar}>
          <PanelBrandMark compact />
          <div className={styles.mobileBranch}>
            <span>Şube</span>
            <strong>{branch?.slug ?? "Şube bulunamadı"}</strong>
          </div>
          <button ref={menuButton} className={styles.secondaryButton} type="button"
            aria-controls="panel-menu" aria-expanded={menuOpen} onClick={() => menuOpen ? closeMenu() : setMenuOpen(true)}>
            Menü
          </button>
        </header>
        <aside className={styles.sidebar} data-open={menuOpen} id="panel-menu" aria-label="Panel menüsü">
          <Link className={styles.brand} href="/panel" aria-label="Bilsoft Kuyumculuk paneli" onNavigate={closeMenu}>
            <PanelBrandMark compact />
            <span className={styles.brandName}>Bilsoft <span className={styles.brandSuffix}>Kuyumculuk</span></span>
          </Link>
          {branch && (
            <>
              <div className={styles.branchField}>
                <label htmlFor="panel-branch">Şube</label>
                <select id="panel-branch" ref={branchField} value={branch.id} onChange={(event) => {
                  const id = event.target.value;
                  if (!session.branches.some((allowed) => allowed.id === id)) return;
                  rememberBranch(id);
                  select(id);
                  if (requestedBranch) setLeavingQuery(locationKey);
                  if (window.location.search || window.location.hash) router.replace(pathname, { scroll: false });
                }}>
                  {session.branches.map(({ id, slug }) => <option key={id} value={id}>{slug}</option>)}
                </select>
              </div>
              <PanelNav canManageUsers={session.manageableBusinesses.length > 0} onNavigate={closeMenu} />
            </>
          )}
          <div className={styles.sessionActions}>
            <button ref={logoutButton} className={styles.secondaryButton} type="button" disabled={loggingOut} onClick={logout}>Çıkış yap</button>
            {logoutError && <PanelNotice className={styles.error} role="alert" action={{ label: "Yeniden çıkış yap", run: logout }}>Çıkış tamamlanamadı. Tekrar deneyin.</PanelNotice>}
          </div>
        </aside>
      </div>
      <main className={styles.main} data-pilot={pilot || undefined} id="panel-content" tabIndex={-1}>
        {branch ? (
          <BranchContext.Provider key={session.draftOwner + branch.id} value={{ branch, manageableBusinesses: session.manageableBusinesses, expire, refreshSession }}>
            <DraftScope owner={session.draftOwner} branch={branch.id}>{children}</DraftScope>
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
