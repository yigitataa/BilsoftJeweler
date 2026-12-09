"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { decimalText } from "./decimal-text";
import { PanelHeading } from "./panel-components";
import { usePanelBranch } from "./panel-session";
import { cashLink, newProductLink, purchaseLink, saleLink, stockLink } from "./record-links";
import panel from "./panel.module.css";
import styles from "./store-day.module.css";

type Total = { count: number; amount: string };
type Activity = {
  kind: "purchase" | "sale" | "refund"; id: string; recordId: string; supplierId: string | null;
  barcode: string; label: string; amount: string; dayId: string | null; movementId: string | null; occurredAt: string;
};
type Snapshot = {
  businessDate: string; purchases: Total; sales: Total; refunds: Total; productCount: number; availableCount: number;
  cash: { businessDate: string; isOpen: boolean; expectedCash: string } | null;
  permissions: { canOpenCash: boolean; canWriteCatalog: boolean; canPurchase: boolean; canReadSales: boolean };
  recent: Activity[];
};
type Load = { state: "loading" | "error" | "denied" } | { state: "ready"; snapshot: Snapshot };

const clock = new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", timeStyle: "short" });
const labels = { purchase: "Tedarikçi alımı", sale: "Satış", refund: "Tam iade" };
const dateText = (date: string) => date.split("-").reverse().join(".");

export function StoreDay() {
  const { branch, expire } = usePanelBranch();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch(`/api/panel/branches/${branch.id}/store-day`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) return expire();
        if (response.status === 403 || response.status === 404) return setLoad({ state: "denied" });
        if (!response.ok) throw new Error("Store day unavailable");
        const snapshot: Snapshot = await response.json();
        if (!controller.signal.aborted) setLoad({ state: "ready", snapshot });
      } catch {
        if (!controller.signal.aborted) setLoad({ state: "error" });
      }
    }
    void read();
    return () => controller.abort();
  }, [branch.id, expire, revision]);

  function refresh() {
    setLoad({ state: "loading" });
    setRevision((current) => current + 1);
  }

  return <>
    <PanelHeading title="Mağaza Özeti" description={`${branch.slug} · İstanbul iş günü`}
      source={load.state === "ready" ? dateText(load.snapshot.businessDate) : undefined} />
    {load.state === "ready" ? <DaySnapshot snapshot={load.snapshot} branch={branch.id} refresh={refresh} /> :
      <section className={`${panel.surface} ${styles.state}`} aria-label="Özet durumu">
        {load.state === "loading" ? <p role="status">Mağaza özeti yükleniyor…</p> :
          <p className={panel.error} role="alert">{load.state === "denied" ?
            "Bu şubenin mağaza özetine erişiminiz yok." : "Mağaza özeti yüklenemedi."}</p>}
        {load.state === "error" && <button className={panel.secondaryButton} onClick={refresh}>Tekrar dene</button>}
      </section>}
  </>;
}

function DaySnapshot({ snapshot, branch, refresh }: { snapshot: Snapshot; branch: string; refresh: () => void }) {
  const { purchases, sales, refunds, productCount, availableCount, cash, permissions, recent } = snapshot;
  const previousCash = cash?.isOpen && cash.businessDate !== snapshot.businessDate;
  const cashLabel = previousCash ? "Bugün kapalı" : cash?.isOpen ? "Açık" : "Kapalı";
  return <div className={panel.stack}>
    <dl className={styles.metrics} aria-label="Mağaza göstergeleri">
      {([[labels.purchase, purchases], [labels.sale, sales], [labels.refund, refunds]] as const).map(([label, total]) =>
        <div key={label}><dt>{label}</dt><dd>{decimalText(total.amount, "TL")}</dd><small>{total.count} işlem</small></div>)}
      <div><dt>Satılabilir stok</dt><dd>{availableCount} parça</dd><Link href="/panel/stok">Stoku aç</Link></div>
      <div><dt>Kasa</dt><dd>{cashLabel}</dd>
        {previousCash ? <Link href="/panel/kasa">{dateText(cash.businessDate)} tarihli kasa açık</Link> :
          cash ? <small>{cash.isOpen ? "Beklenen nakit" : "Kapanış"} · {decimalText(cash.expectedCash, "TL")}</small> :
          <small>Bugün kasa açılmadı</small>}
      </div>
    </dl>
    <section className={panel.surface} aria-labelledby="store-activity">
      <header className={panel.sectionBar}>
        <h2 id="store-activity">Son işlemler</h2>
        <button className={panel.secondaryButton} onClick={refresh}>Yenile</button>
      </header>
      {recent.length ? <ul className={styles.activity}>
        {recent.map((item) => <li key={`${item.kind}-${item.id}`}>
          <div>
            <strong>{labels[item.kind]}</strong>
            <p>{item.label} · {decimalText(item.amount, "TL")} · <time dateTime={item.occurredAt}>
              {clock.format(new Date(item.occurredAt))}</time></p>
          </div>
          <div className={styles.links}>
            {item.supplierId ? <Link href={purchaseLink(branch, item.supplierId, item.recordId)}>Alım kaydı</Link> :
              permissions.canReadSales && <Link href={saleLink(branch, item.recordId)}>Satış detayı</Link>}
            {item.dayId && item.movementId && <Link href={cashLink(branch, item.dayId, item.movementId)}>Kasa hareketi</Link>}
            <Link href={stockLink(branch, item.barcode)}>Parça kaydı · {item.barcode}</Link>
          </div>
        </li>)}
      </ul> : <div className={styles.state}>
        <p>Bugün tedarikçi alımı, satış veya tam iade kaydı yok.</p>
        <div className={styles.links}>
          {!cash && permissions.canOpenCash && <Link className={panel.primaryButton} href="/panel/kasa">Kasayı aç</Link>}
          {!productCount && permissions.canWriteCatalog &&
            <Link className={panel.secondaryButton} href={newProductLink(branch)}>Ürün kartı oluştur</Link>}
          {permissions.canPurchase &&
            <Link className={panel.secondaryButton} href="/panel/cari#supplier-purchase">Tedarikçi alımı kaydet</Link>}
        </div>
      </div>}
    </section>
  </div>;
}
