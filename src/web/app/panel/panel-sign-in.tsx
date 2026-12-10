import { GoldBackground } from "./gold-background";
import styles from "./panel-sign-in.module.css";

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
          <span className={styles.brandMark} aria-hidden="true"><span /></span>
          Bilsoft Kuyumculuk
        </p>
        <h1 className={styles.title} id="panel-sign-in-title">Tezgâh paneli</h1>
        {state === "loading" ? (
          <p className={styles.intro} role="status">Oturum denetleniyor…</p>
        ) : state === "error" ? (
          <>
            <p className={styles.intro} role="alert">Oturum hizmetine ulaşılamadı.</p>
            <button className={styles.signIn} type="button" onClick={props.onRetry}>Tekrar dene</button>
          </>
        ) : (
          <>
            {(expired || message) && (
              <p className={styles.intro} role={expired || loginError ? "alert" : undefined}>
                {expired ? "Oturumunuz sona erdi. Devam etmek için yeniden giriş yapın." : message}
              </p>
            )}
            {needsCredentials ? (
              <form className={styles.credentials} action={props.href} method="post">
                <label className={styles.field}>
                  E-posta
                  <input name="email" type="email" autoComplete="username" maxLength={254} required />
                </label>
                <label className={styles.field}>
                  Parola
                  <input name="password" type="password" autoComplete="current-password" maxLength={256} required />
                </label>
                <button className={styles.signIn} type="submit">
                  {actionLabel}<span className={styles.arrow} aria-hidden="true" />
                </button>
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
