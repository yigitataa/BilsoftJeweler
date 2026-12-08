"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import styles from "../panel.module.css";
import accessStyles from "../kullanicilar/access.module.css";

export function ClaimInvitation({ onClaim }: { onClaim: () => void }) {
  const [state, setState] = useState<"ready" | "saving" | "done">("ready");
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code")).trim();
    if (!/^[a-f0-9]{64}$/i.test(code)) {
      setError("Davet kodu 64 karakter olmalı.");
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    setError("");
    setState("saving");
    try {
      const response = await fetch("/api/panel/access/claim", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });
      if (controller.signal.aborted) return;
      if (response.ok) {
        setState("done");
        onClaim();
        return;
      }

      setState("ready");
      setError(response.status === 403 ? "Kimlik sağlayıcısında doğrulanmış e-posta ile giriş yapın." :
        response.status === 404 ? "Bu e-posta için geçerli bir davet bulunamadı. Kodun süresini kontrol edin." :
        response.status === 409 ? "Bu işletmede hesabınız zaten kayıtlı. Yöneticinizle görüşün." :
        "Davet kabul edilemedi. Yeniden deneyin.");
    } catch {
      if (controller.signal.aborted) return;
      setState("ready");
      setError("Davet yanıtı alınamadı. Paneli yenileyip erişiminizi kontrol edin.");
    }
  }

  return (
    <section className={styles.ruleBoard} aria-labelledby="claim-title">
      <h2 id="claim-title">Davet kabul et</h2>
      {state === "done" ? (
        <p role="status">Davet kabul edildi. <Link href="/panel/stok">Stok ekranını aç</Link></p>
      ) : (
        <form className={accessStyles.form} onSubmit={submit}>
          <p>Davet e-postasıyla eşleşen doğrulanmış hesabınızla giriş yaptıktan sonra kodu girin.</p>
          <label htmlFor="invitation-code">Davet kodu</label>
          <input id="invitation-code" name="code" required maxLength={64} autoComplete="off" spellCheck={false}
            disabled={state === "saving"} />
          <button className={styles.primaryButton} type="submit" disabled={state === "saving"}>
            Daveti kabul et
          </button>
        </form>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </section>
  );
}
