"use client";

import { usePublicPrice } from "./use-public-price";
import styles from "./price-display.module.css";

// Kaynak zamanını ekranın yerel ayarlarından bağımsız olarak Türkçe ve İstanbul saatinde göster.
const sourceTime = new Intl.DateTimeFormat("tr-TR", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "Europe/Istanbul",
});

// API durumlarının ekranda gösterilen Türkçe açıklamaları.
const freshnessLabels = {
  FRESH: "Güncel",
  STALE: "Son bilinen fiyat",
  UNAVAILABLE: "Fiyat verisi yok",
};

// Ekran tipini ve şubeyi alır. Geçerli fiyat yoksa UNAVAILABLE ve tire ile boş alanlar gösterir.
export default function PriceDisplay({ screen, slug }: { screen: "tv" | "vitrin"; slug: string }) {
  const publication = usePublicPrice(slug);
  const status = publication?.status ?? "UNAVAILABLE";

  return (
    <main className={styles.screen} data-screen={screen}>
      <header className={styles.header}>
        <span>Bilsoft Kuyumculuk</span>
        <span>{screen === "tv" ? "TV" : "Vitrin"}</span>
      </header>

      {/* Fiyat bölgesindeki değişiklikleri yardımcı teknolojilere duyur. Testler data-testid üzerinden alanları okur. */}
      <section className={styles.board} aria-labelledby="price-title" aria-live="polite">
        <div className={styles.quote}>
          <h1 id="price-title">Has Gram Altın</h1>
          <p className={styles.unit}>Satış · TRY / gram</p>
          <p className={styles.price} data-testid="price-amount">{publication?.amount ?? "—"}</p>
        </div>

        <dl className={styles.details}>
          <div className={styles.freshness} data-state={status}>
            <dt>Güncellik</dt>
            <dd>
              <strong data-testid="price-status">{status}</strong>
              <span>{freshnessLabels[status]}</span>
            </dd>
          </div>
          <div>
            <dt>Kaynak zamanı</dt>
            <dd data-testid="price-observed-at">
              {publication ? (
                <time dateTime={publication.observedAt}>
                  {sourceTime.format(new Date(publication.observedAt))} TSİ
                </time>
              ) : "—"}
            </dd>
          </div>
          <div>
            <dt>Yayın sürümü</dt>
            <dd data-testid="price-version">{publication?.version ?? "—"}</dd>
          </div>
        </dl>
      </section>
    </main>
  );
}
