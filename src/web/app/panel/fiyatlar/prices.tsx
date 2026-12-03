"use client";

import { useState } from "react";
import { freshnessLabels, sourceTime } from "../../price-display/price-presentation";
import { usePublicPrice } from "../../price-display/use-public-price";
import { usePanelBranch } from "../panel-session";
import { PriceRule } from "./price-rule";
import styles from "../panel.module.css";

const integerFormat = new Intl.NumberFormat("tr-TR");

export function Prices() {
  const { branch } = usePanelBranch();
  const [revision, setRevision] = useState(0);
  const { publication, readStatus } = usePublicPrice(branch.slug, revision);
  const status = publication?.status ?? "UNAVAILABLE";
  const loading = readStatus === "loading";
  const [lira, kurus] = publication?.amount.split(".") ?? [];

  return (
    <>
      <section className={styles.priceBoard} aria-labelledby="quote-title" aria-busy={loading}>
        <div className={styles.quote}>
          <h2 id="quote-title">Has Gram Altın</h2>
          <p>Satış fiyatı · TL / gram</p>
          <p className={styles.quoteAmount} data-testid="panel-price-amount">
            {loading ? <span className={styles.skeleton} aria-hidden="true" /> :
              lira ? `${integerFormat.format(BigInt(lira))},${kurus}` : "—"}
          </p>
        </div>
        <div className={styles.quoteDetails} aria-live="polite">
          <dl className={styles.ledger}>
            <div>
              <dt>Güncellik</dt>
              <dd className={styles.priceStatus} data-state={loading ? undefined : status}>
                <strong data-testid="panel-price-status">{loading ? "Yükleniyor" : status}</strong>
                {!loading && <span>{freshnessLabels[status]}</span>}
              </dd>
            </div>
            <div>
              <dt>Kaynak zamanı</dt>
              <dd data-testid="panel-price-observed-at">
                {publication ? (
                  <time dateTime={publication.observedAt}>
                    {sourceTime.format(new Date(publication.observedAt))} TSİ
                  </time>
                ) : "—"}
              </dd>
            </div>
            <div>
              <dt>Yayın sürümü</dt>
              <dd data-testid="panel-price-version">{publication?.version ?? "—"}</dd>
            </div>
            <div><dt>Kamu yayın adresi</dt><dd><code>{branch.slug}</code></dd></div>
          </dl>
          {readStatus === "error" && <p className={styles.error}>Kamu fiyat yayınına ulaşılamadı. Yeniden denenecek.</p>}
        </div>
      </section>
      <PriceRule onSaved={() => setRevision((current) => current + 1)} />
    </>
  );
}
