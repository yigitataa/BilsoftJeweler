"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { groupPrices, useMarketPrices, type MarketPrice } from "./use-market-prices";
import { freshnessLabels, sourceTime } from "./price-presentation";
import { GoldArt } from "./gold-art";
import { useTvProducts } from "./tv-products";
import styles from "./price-display.module.css";

const featured = [
  ["XAU_FINE_GRAM", "Has Gram Altın"],
  ["XAU_FULL", "Tam Altın"],
  ["XAU_QUARTER", "Çeyrek Altın"],
];
type Row = ReturnType<typeof groupPrices>[number];
const currency = new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function PriceDisplay({ screen, slug, hubUrl }: {
  screen: "tv" | "vitrin"; slug: string; hubUrl?: string;
}) {
  const { prices, readStatus, streamDelayed } = useMarketPrices(`/api/v2/public/stores/${encodeURIComponent(slug)}/prices`, 0, undefined, hubUrl, slug);
  const rows = groupPrices(prices);
  const message = streamDelayed ? "STALE · Ekran güncellemesi gecikti" : readStatus === "error" ? "Bağlantı kesildi · Yeniden deneniyor" :
    readStatus === "loading" ? "Fiyatlar yükleniyor" : !rows.length ? "Bu şube için seçili yayın kalemi yok." : "";

  return (
    <main className={styles.screen} data-screen={screen}>
      {screen === "tv" ? <Television rows={rows} slug={slug} message={message} /> :
        <Ticker rows={rows} message={message} />}
    </main>
  );
}

function Television({ rows, slug, message }: { rows: Row[]; slug: string; message: string }) {
  const product = useTvProducts(slug);
  return (
    <>
      <header className={styles.header}>
        <span className={styles.brand}>
          <svg viewBox="0 0 60 50" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M2 16 15 2H45L58 16 30 47ZM2 16H58M30 47 17 16 30 2 43 16ZM15 2 17 16M45 2 43 16" />
          </svg>
          Bilsoft Kuyumculuk
        </span>
        <span>{product ? "Koleksiyon" : "Altın fiyatları"}</span>
      </header>
      <section className={styles.board} aria-label="Altın fiyatları" data-compact={!!product}>
        {featured.map(([symbol, name]) => (
          <article key={symbol} data-symbol={symbol}>
            <div className={styles.art}><GoldArt kind={symbol} /></div>
            {symbol === "XAU_FINE_GRAM" ? <h1>{name}</h1> : <h2>{name}</h2>}
            <Quote row={rows.find(row => row.symbol === symbol)} />
          </article>
        ))}
      </section>
      {product && <Advertisement key={product.revision} product={product} />}
      {message && <span role="status" className={styles.notice}>{message}</span>}
    </>
  );
}

function Advertisement({ product }: { product: NonNullable<ReturnType<typeof useTvProducts>> }) {
  const [failed, setFailed] = useState("");
  return (
    <section className={styles.ad} aria-label="Ürün tanıtımı">
      <div className={styles.art} key={product.src}>
        {failed === product.src ? <span>Görsel yüklenemedi</span> :
          <img src={product.src} alt={product.name + " · " + product.angle} onError={() => setFailed(product.src)} />}
      </div>
      <div>
        <small>Görünüm {product.angle} / {product.frames}</small>
        <h2 data-long={product.name.length > 45}>{product.name}</h2>
        <strong>{currency.format(product.priceTry)} ₺</strong>
      </div>
    </section>
  );
}

function Ticker({ rows, message }: { rows: Row[]; message: string }) {
  const unit = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [copies, setCopies] = useState(2);
  useEffect(() => {
    const element = unit.current!;
    const observer = new ResizeObserver(() => {
      const size = element.getBoundingClientRect().width;
      if (!size) return;
      setWidth(size);
      setCopies(Math.ceil(window.innerWidth / size) + 1);
    });
    observer.observe(element);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, []);
  return (
    <section className={styles.strip} aria-label="Vitrin fiyatları">
      <div className={styles.track} style={{ "--shift": `-${width}px`, animationDuration: `${width / 85}s` } as CSSProperties}>
        {Array.from({ length: copies }, (_, i) => (
          <div key={i} ref={i === 0 ? unit : undefined} aria-hidden={i !== 0}>
            {message && <span role="status">{message}</span>}
            {rows.map(row => (
              <article key={row.symbol} data-symbol={i === 0 ? row.symbol : undefined}>
                {i === 0 && row.symbol === "XAU_FINE_GRAM" ? <h1>{row.name}</h1> : <h2>{row.name}</h2>}
                <Quote row={row} copy={i !== 0} />
              </article>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function Quote({ row, copy }: { row?: Row; copy?: boolean }) {
  return <>
    <Side label="Alış" price={row?.buy} />
    <Side label="Satış" price={row?.sell} primary={!copy && row?.symbol === "XAU_FINE_GRAM"} />
  </>;
}

function Side({ price, label, primary }: { price?: MarketPrice; label: string; primary?: boolean }) {
  const status = price?.status ?? "UNAVAILABLE";
  const amount = price?.amount;
  const formatted = amount ? amount.replace(".", ",").replace(/\B(?=(\d{3})+,)/g, ".") : "—";
  return (
    <div className={styles.side} title={price?.observedAt ? sourceTime.format(new Date(price.observedAt)) : undefined} data-direction={price?.direction} data-state={status}>
      <span>{label}
        {status !== "FRESH" && status !== "UNAVAILABLE" && <small>{freshnessLabels[status]}</small>}
        {price?.sourceKind === "MANUAL" && <small>Manuel</small>}
      </span>
      <b data-testid={primary ? "price-amount" : undefined} data-amount={amount ?? "—"}
        data-version={price?.publicationVersion ?? "—"} data-observed={price?.observedAt} data-status={status}
        style={{ "--digits": Math.max(9, formatted.length) } as CSSProperties}>
        {formatted}
      </b>
      {amount && <span>₺</span>}
    </div>
  );
}
