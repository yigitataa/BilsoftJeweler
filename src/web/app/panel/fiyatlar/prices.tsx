"use client";

import { PanelNotice } from "../panel-notice";
import { useEffect, useState } from "react";
import { freshnessLabels, sourceTime } from "../../price-display/price-presentation";
import { groupPrices, sourceNames, useMarketPrices } from "../../price-display/use-market-prices";
import { MarketManagement } from "./market-management";
import { usePanelBranch } from "../panel-session";
import { PriceRule } from "./price-rule";
import styles from "../panel.module.css";
import market from "./market-management.module.css";
import { decimalText } from "../decimal-text";

const integerFormat = new Intl.NumberFormat("tr-TR");

function PriceAge({ observedAt, deadline }: { observedAt: string | null; deadline: number }) {
  const [now, setNow] = useState<number>();
  useEffect(() => {
    setNow(performance.now());
    const timer = window.setInterval(() => setNow(performance.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!observedAt || now === undefined || !Number.isFinite(deadline)) return <>—</>;
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  return <>{remaining ? remaining + " sn kaldı" : "Süre doldu"}</>;
}

export function Prices({ hubUrl }: { hubUrl?: string }) {
  const { branch, expire } = usePanelBranch();
  const [revision, setRevision] = useState(0);
  const endpoint = `/api/panel/branches/${branch.id}/market-prices`;
  const { prices, management, readStatus, streamDelayed, liveStream, checkedAt, recoveries, streamVersion } =
    useMarketPrices(endpoint, revision, expire, hubUrl, branch.slug);
  const publication = prices.find((price) => price.symbol === "XAU_FINE_GRAM" && price.direction === "SELL");
  const buy = prices.find((price) => price.symbol === "XAU_FINE_GRAM" && price.direction === "BUY");
  const refresh = () => setRevision((current) => current + 1);
  const status = publication?.status ?? "UNAVAILABLE";
  const loading = readStatus === "loading";
  const missing = groupPrices(prices).flatMap(row => {
    const sides = [row.buy?.status === "UNAVAILABLE" && "alış", row.sell?.status === "UNAVAILABLE" && "satış"].filter(Boolean);
    return sides.length ? [row.name + " (" + sides.join(", ") + ")"] : [];
  });
  const [lira, kurus] = publication?.amount?.split(".") ?? [];

  return (
    <>
      <section className={`${styles.priceBoard} ${market.board}`} aria-labelledby="quote-title" aria-busy={loading}>
        <div className={styles.quote}>
          <h2 id="quote-title" tabIndex={-1}>Has Gram Altın</h2>
          <p>Satış fiyatı · TL / gram</p>
          <p className={styles.quoteAmount} data-testid="panel-price-amount">
            {loading ? <span className={styles.skeleton} aria-hidden="true" /> :
              lira ? `${integerFormat.format(BigInt(lira))},${kurus}` : "—"}
          </p>
          {!loading && <div className={market.buy}><span>Alış fiyatı</span>
            <b>{buy?.amount ? decimalText(buy.amount, "TL / gram") : "—"}</b>
            <small>{freshnessLabels[buy?.status ?? "UNAVAILABLE"]}</small>
          </div>}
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
            <div><dt>Satış kaynağı</dt><dd>{publication?.source ? (sourceNames[publication.source] ?? publication.source) : "—"}</dd></div>
            <div>
              <dt>Kaynak zamanı</dt>
              <dd data-testid="panel-price-observed-at">
                {publication?.observedAt ? (
                  <time dateTime={publication.observedAt}>
                    {sourceTime.format(new Date(publication.observedAt))} TSİ
                  </time>
                ) : "—"}
              </dd>
            </div>
            <div>
              <dt>Yayın sürümü</dt>
              <dd data-testid="panel-price-version">{publication?.publicationVersion ?? "—"}</dd>
            </div>
            <div><dt>Kamu yayın adresi</dt><dd><code>{branch.slug}</code></dd></div>
          </dl>
          {readStatus === "ready" && missing.length > 0 &&
            <PanelNotice role="alert" guidance="Kur kalemlerinde ürünün kaynak bilgisini inceleyin. Güncel fiyat yayımlandığında listeyi yenileyin."
              action={{ label: "Fiyatları yenile", run: refresh }}>
              Fiyat alınamayan kalemler · {missing.join(", ")}
            </PanelNotice>}
          {readStatus === "error" && <PanelNotice className={styles.error} role="alert"
            guidance="İnternet bağlantınızı kontrol edin. Güncel fiyat görünene kadar satış kurunu kullanmayın."
            action={{ label: "Fiyatları yenile", run: refresh }}>Şube fiyatlarına ulaşılamadı. Yeniden denenecek.</PanelNotice>}
        </div>
      </section>
      <section className={market.stream} aria-label="Fiyat akışı" data-testid="market-stream">
        <div><small>Fiyat akışı</small><strong data-testid="stream-mode">
          {streamDelayed ? "STALE · Ekran güncellemesi gecikti" : liveStream ? "SignalR + REST" : "REST · 5 sn"}
        </strong></div>
        <div><small>Şube sürümü</small><strong data-testid="stream-version">
          {streamVersion == null ? "—" : "v" + streamVersion}
        </strong></div>
        <div><small>Son sürüm kontrolü</small><strong data-testid="stream-check">
          {checkedAt && liveStream ? sourceTime.format(new Date(checkedAt)) : "—"}
        </strong></div>
        <div><small>Has gram satış süresi</small><strong>
          <PriceAge observedAt={publication?.observedAt ?? null} deadline={publication?.deadline ?? Infinity} />
        </strong></div>
        <div><small>REST ile telafi</small><strong data-testid="stream-recovered">{recoveries}</strong></div>
      </section>
      <PriceRule onSaved={refresh} />
      {(management || prices.length > 0) && (
        <MarketManagement rows={groupPrices(prices)} management={management} endpoint={endpoint} refresh={refresh} />
      )}
    </>
  );
}
