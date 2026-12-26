"use client";

import { PanelNotice } from "./panel-notice";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { GoldBackground } from "./gold-background";
import { PanelBrandMark } from "./panel-brand";
import styles from "./panel-sign-in.module.css";
import panel from "./panel.module.css";

type SignInProps =
  | { state: "loading" }
  | { state: "error"; onRetry: () => void }
  | { state: "signedOut" | "expired"; href: string; loginError: string | null; demoCredentials: boolean };

const loginErrors: Record<string, string> = {
  yapilandirma: "Kimlik sağlayıcısı henüz yapılandırılmamış.",
  baglanti: "Giriş hizmetine ulaşılamadı. Tekrar deneyin.",
  gecersiz: "Giriş doğrulanamadı. Kimlik sağlayıcısından tekrar giriş yapın.",
  parola: "E-posta veya parola geçersiz.",
};

export function PanelSignIn(props: SignInProps) {
  const submitted = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return;
      submitted.current = false;
      setSubmitting(false);
    }

    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  function beginSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitted.current) return;
    const form = event.currentTarget;
    submitted.current = true;
    setSubmitting(true);
    // Let the pending card paint before the native POST starts navigation.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (form.isConnected) form.submit();
    }));
  }

  const { state } = props;
  const expired = state === "expired";
  const loginError = state === "signedOut" && props.loginError;
  const needsCredentials = (state === "signedOut" || expired) && props.demoCredentials;
  const actionLabel = expired ? "Yeniden giriş yap" : "Giriş yap";
  const message = loginError && Object.hasOwn(loginErrors, loginError)
    ? loginErrors[loginError]
    : needsCredentials ? "" : "Devam etmek için giriş yapın.";

  return (
    <div className={styles.frame}>
      <main className={styles.card} aria-labelledby="panel-sign-in-title">
        <p className={styles.brand}>
          <PanelBrandMark />
          Bilsoft Kuyumculuk
        </p>
        <h1 className={styles.title} id="panel-sign-in-title">Tezgâh paneli</h1>
        {state === "loading" ? (
          <p className={styles.intro} role="status">Oturum denetleniyor…</p>
        ) : state === "error" ? (
          <>
            <PanelNotice className={styles.intro} role="alert" action={{ label: "Bağlantıyı yeniden dene", run: props.onRetry }}>Oturum hizmetine ulaşılamadı.</PanelNotice>
            <button className={styles.signIn} type="button" onClick={props.onRetry}>Tekrar dene</button>
          </>
        ) : (
          <>
            {(expired || message) && (
              <PanelNotice className={styles.intro} guidance={expired ? "Giriş yapıp çalıştığınız şubeyi yeniden seçin." : "Giriş bilgilerinizi kontrol edin. Sorun sürerse şube yöneticinizle görüşün."} role={expired || loginError ? "alert" : undefined}>
                {expired ? "Oturumunuz sona erdi. Devam etmek için yeniden giriş yapın." : message}
              </PanelNotice>
            )}
            {needsCredentials ? (
              <form className={styles.credentials} action={props.href} method="post" onSubmit={beginSubmit}>
                <label className={styles.field}>
                  E-posta
                  <input name="email" type="email" autoComplete="username" maxLength={254} required />
                </label>
                <label className={styles.field}>
                  Parola
                  <input name="password" type="password" autoComplete="current-password" maxLength={256} required />
                </label>
                <button className={styles.signIn} type="submit" disabled={submitting}>
                  {submitting ? "Giriş yapılıyor…" : actionLabel}
                  {!submitting && <span className={styles.arrow} aria-hidden="true" />}
                </button>
                <span className={panel.visuallyHidden} role="status">{submitting && "Giriş yapılıyor…"}</span>
              </form>
            ) : (
              <a className={styles.signIn} href={props.href}>
                {actionLabel}<span className={styles.arrow} aria-hidden="true" />
              </a>
            )}
          </>
        )}
      </main>
      <GoldBackground />
    </div>
  );
}
