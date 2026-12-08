"use client";

import { groupPrices, sourceNames, unitNames, useMarketPrices, type MarketPrice } from "./use-market-prices";
import { freshnessLabels, sourceTime } from "./price-presentation";
import styles from "./price-display.module.css";

export default function PriceDisplay({ screen, slug }: { screen: "tv" | "vitrin"; slug: string }) {
  const { prices, readStatus } = useMarketPrices(`/api/v2/public/stores/${encodeURIComponent(slug)}/prices`);
  const rows = groupPrices(prices);
  const gold = rows.find((row) => row.symbol === "XAU_FINE_GRAM");
  const status = gold?.sell?.status ?? "UNAVAILABLE";
  const remaining = rows.filter((row) => row !== gold);

  return (
    <main className={styles.screen} data-screen={screen}>
      <header className={styles.header}>
        <span>Bilsoft Kuyumculuk</span>
        <span>{slug} · {screen === "tv" ? "TV" : "Vitrin"}</span>
      </header>

      {(gold || !rows.length && readStatus !== "ready") ? (
        <section className={styles.board} aria-labelledby="price-title" aria-live="polite" data-symbol="XAU_FINE_GRAM">
          <div className={styles.quote}>
            <h1 id="price-title">Has Gram Altın</h1>
            <p className={styles.unit}>Satış · TL / has g</p>
            <p className={styles.price} data-testid="price-amount">{gold?.sell?.amount ?? "—"}</p>
          </div>
          <dl className={styles.details}>
            <div className={styles.freshness} data-state={status}>
              <dt>Satış güncelliği</dt>
              <dd>
                <strong data-testid="price-status">{status}</strong>
                <span>{gold?.sell?.source ? sourceNames[gold.sell.source] : freshnessLabels[status]}</span>
              </dd>
            </div>
            <div>
              <dt>Kaynak zamanı</dt>
              <dd data-testid="price-observed-at"><ObservedAt price={gold?.sell} /></dd>
            </div>
            <div><dt>Yayın sürümü</dt><dd data-testid="price-version">{gold?.sell?.publicationVersion ?? "—"}</dd></div>
            <div><dt>Alış · TL / has g</dt><dd><Side price={gold?.buy} /></dd></div>
          </dl>
        </section>
      ) : <h1 className={styles.listTitle}>Kur panosu</h1>}

      {remaining.length > 0 && (
        <table className={styles.rates}>
          <thead><tr><th scope="col">Kalem</th><th scope="col">Alış</th><th scope="col">Satış</th></tr></thead>
          <tbody>
            {remaining.map((row) => (
              <tr key={row.symbol} data-symbol={row.symbol}>
                <th scope="row">{row.name}<small>{unitNames[row.unit]}</small></th>
                <td><Side price={row.buy} /></td>
                <td><Side price={row.sell} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {readStatus === "ready" && rows.length === 0 && <p>Bu şube için seçili yayın kalemi yok.</p>}
      {readStatus === "error" && <p role="status">Yayına ulaşılamadı. Bağlantı yeniden denenecek.</p>}
    </main>
  );
}

function ObservedAt({ price }: { price?: MarketPrice }) {
  return price?.observedAt ? (
    <time dateTime={price.observedAt}>{sourceTime.format(new Date(price.observedAt))} TSİ</time>
  ) : "—";
}

function Side({ price }: { price?: MarketPrice }) {
  const status = price?.status ?? "UNAVAILABLE";
  return (
    <span className={`${styles.side} ${styles.freshness}`} data-state={status} data-direction={price?.direction}>
      <b>{price?.amount ?? "—"}</b>
      <strong>{status}</strong>
      {price?.observedAt && (
        <small>{price.source && sourceNames[price.source]} · <ObservedAt price={price} /></small>
      )}
    </span>
  );
}
