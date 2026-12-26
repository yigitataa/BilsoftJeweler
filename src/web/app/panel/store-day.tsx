"use client";

import { PanelNotice } from "./panel-notice";
import Link from "next/link";
import { useEffect, useState } from "react";
import { decimalText } from "./decimal-text";
import { PanelHeading } from "./panel-components";
import { usePanelBranch } from "./panel-session";
import { cashLink, goldLink, newProductLink, purchaseLink, saleLink, stockLink } from "./record-links";
import { dailyReport } from "./raporlar/report-links";
import type { Activity, CashDay, Total } from "./raporlar/report-models";
import panel from "./panel.module.css";
import styles from "./store-day.module.css";

type Recent = Omit<Activity, "kind"> & { kind: Activity["kind"] | "cash_movement" | "stock_received" | "gold_movement" };

type Snapshot = {
  businessDate: string; purchases: Total; sales: Total; refunds: Total; netSales: string; productCount: number; availableCount: number;
  cash: CashDay | null;
  permissions: { canOpenCash: boolean; canWriteCatalog: boolean; canPurchase: boolean; canReadSales: boolean };
  recent: Recent[];
  outstanding: { customerTry: string; supplierTry: string; customerFine: string; supplierFine: string };
  custody: { usd: string; eur: string; fineGrams: string };
  pendingDocuments: { id: string; saleId: string; kind: "invoice" | "archive"; state: "draft" | "uncertain" | "failed"; updatedAt: string }[];
};
type Load = { state: "loading" | "error" | "denied" } | { state: "ready"; snapshot: Snapshot };

const clock = new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", timeStyle: "short" });
const labels = { purchase: "Tedarikçi alımı", sale: "Satış", refund: "Tam iade", supplier_return: "Tedarikçiye iade",
  cash_movement: "Kasa işlemi", stock_received: "Stok girişi", gold_movement: "Altın kasası işlemi" };
const documentStates = { draft: "Taslak", uncertain: "Sonuç bekleniyor", failed: "Gönderim hatası" };
const documentTime = new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", dateStyle: "short", timeStyle: "short" });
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
      source={load.state === "ready" ? dateText(load.snapshot.businessDate) : undefined}
      actions={load.state === "ready" && <a className={panel.secondaryButton} href="#store-activity">Son işlemlere git</a>} />
    {load.state === "ready" ? <DaySnapshot snapshot={load.snapshot} branch={branch.id} refresh={refresh} /> :
      <section className={`${panel.surface} ${styles.state}`} aria-label="Özet durumu">
        {load.state === "loading" ? <p role="status">Mağaza özeti yükleniyor…</p> :
          <PanelNotice className={panel.error} role="alert"
            guidance={load.state === "denied" ? "Şube seçimini kontrol edin veya yöneticinizden özet erişimi isteyin." : undefined}
            action={load.state === "error" ? { label: "Özeti yeniden yükle", run: refresh } : undefined}>{load.state === "denied" ?
            "Bu şubenin mağaza özetine erişiminiz yok." : "Mağaza özeti yüklenemedi."}</PanelNotice>}
        {load.state === "error" && <button className={panel.secondaryButton} onClick={refresh}>Tekrar dene</button>}
      </section>}
  </>;
}

function DaySnapshot({ snapshot, branch, refresh }: { snapshot: Snapshot; branch: string; refresh: () => void }) {
  const { businessDate, purchases, sales, refunds, netSales, productCount, availableCount, cash, permissions, recent,
    outstanding, custody, pendingDocuments } = snapshot;
  const previousCash = cash?.isOpen && cash.businessDate !== businessDate;
  const cashLabel = previousCash ? "Bugün kapalı" : cash?.isOpen ? "Açık" : "Kapalı";
  const cashReport = dailyReport(branch, "kasa", businessDate);
  const salesReport = dailyReport(branch, "satis", businessDate);
  const customerReport = dailyReport(branch, "cari", businessDate, "customer");
  const supplierReport = dailyReport(branch, "cari", businessDate, "supplier");
  return <div className={panel.stack}>
    <dl className={styles.metrics} aria-label="Mağaza göstergeleri">
      {([["Tedarikçi alımı", purchases, dailyReport(branch, "alim", businessDate)], ["Brüt satış", sales, salesReport],
        ["Tam iade", refunds, salesReport]] as const).map(([label, total, href]) =>
        <div key={label}><dt>{label}</dt><dd><Link href={href}>{decimalText(total.amount, "TL")}</Link></dd>
          <small>{total.count} işlem</small><small> · {total.lineCount} satır</small></div>)}
      <div><dt>Net satış</dt><dd><Link href={salesReport}>{decimalText(netSales, "TL")}</Link></dd></div>
      <div><dt>Satılabilir stok</dt><dd><Link href={dailyReport(branch, "stok", businessDate)}>{availableCount} parça</Link></dd>
        <Link href="/panel/stok">Stoku aç</Link></div>
      <div><dt>Kasa</dt><dd><Link href={cashReport}>{cashLabel}</Link></dd>
        {previousCash ? <Link href={cashLink(branch, cash.id)}>{dateText(cash.businessDate)} tarihli kasa açık</Link> :
          cash ? <>
            <small><Link href={cashReport}>{cash.isOpen ? "Beklenen nakit" : "Kapanış sayımı"} · {decimalText(cash.countedCash ?? cash.expectedCash, "TL")}</Link></small>
            {cash.isOpen && cash.reopenCount > 0 && <small className={styles.detail}>Yeniden açıldı</small>}
            {cash.difference && <small className={styles.detail}>Fark · {decimalText(cash.difference, "TL")}</small>}
          </> : <small>Bugün kasa açılmadı</small>}
      </div>
    </dl>
    <dl className={`${styles.metrics} ${styles.balances}`} aria-label="Cari ve kasa bakiyeleri">
      <div><dt>Ödenmemiş müşteri bakiyesi</dt><dd><Link href={customerReport}>{decimalText(outstanding.customerTry, "TL")}</Link></dd>
        <small><Link href={customerReport}>{decimalText(outstanding.customerFine, "has g")}</Link></small></div>
      <div><dt>Ödenmemiş tedarikçi bakiyesi</dt><dd><Link href={supplierReport}>{decimalText(outstanding.supplierTry, "TL")}</Link></dd>
        <small><Link href={supplierReport}>{decimalText(outstanding.supplierFine, "has g")}</Link></small></div>
      <div><dt>POS</dt><dd><Link href={cashReport}>{decimalText(cash && !previousCash ? cash.cardTotal : "0.00", "TL")}</Link></dd></div>
      <div><dt>USD</dt><dd><Link href={cashReport}>{decimalText(custody.usd, "USD")}</Link></dd></div>
      <div><dt>EUR</dt><dd><Link href={cashReport}>{decimalText(custody.eur, "EUR")}</Link></dd></div>
      <div><dt>Altın kasası</dt><dd><Link href={cashReport}>{decimalText(custody.fineGrams, "has g")}</Link></dd></div>
    </dl>
    <section className={panel.surface} aria-labelledby="store-activity">
      <header className={panel.sectionBar}>
        <h2 id="store-activity" className={styles.activityTarget} tabIndex={-1}>Son işlemler</h2>
        <button className={panel.secondaryButton} onClick={refresh}>Yenile</button>
      </header>
      {recent.length ? <ul className={styles.activity}>
        {recent.map((item) => <li key={`${item.kind}-${item.id}`}>
          <div>
            <strong>{item.isExchange ? (item.kind === "refund" ? "Takas iadesi" : "Takas satışı") : labels[item.kind]}</strong>
            <p>{item.label} · {item.kind !== "stock_received" && item.kind !== "gold_movement" &&
              <>{decimalText(item.amount, "TL")} · </>}<time dateTime={item.occurredAt}>
              {clock.format(new Date(item.occurredAt))}</time></p>
          </div>
          <div className={styles.links}>
            {item.supplierId ? <Link href={purchaseLink(branch, item.supplierId, item.recordId)}>Alım kaydı</Link> :
              (item.kind === "sale" || item.kind === "refund") && permissions.canReadSales && <Link href={item.isExchange ? goldLink(branch, item.recordId) : saleLink(branch, item.recordId)}>Satış detayı</Link>}
            {item.dayId && item.movementId && <Link href={cashLink(branch, item.dayId, item.movementId)}>Kasa hareketi</Link>}
            {item.barcode && <Link href={stockLink(branch, item.barcode)}>Parça kaydı · {item.barcode}</Link>}
            {item.kind === "gold_movement" && <Link href={goldLink(branch, item.recordId)}>Altın hareketi</Link>}
          </div>
        </li>)}
      </ul> : <div className={styles.state}>
        <p>Bugün işlem kaydı yok.</p>
        <div className={styles.links}>
          {!cash && permissions.canOpenCash && <Link className={panel.primaryButton} href="/panel/kasa">Kasayı aç</Link>}
          {!productCount && permissions.canWriteCatalog &&
            <Link className={panel.secondaryButton} href={newProductLink(branch)}>Ürün kartı oluştur</Link>}
          {permissions.canPurchase &&
            <Link className={panel.secondaryButton} href="/panel/cari#supplier-purchase">Tedarikçi alımı kaydet</Link>}
        </div>
      </div>}
    </section>
    {pendingDocuments.length > 0 && <section className={panel.surface} aria-labelledby="pending-documents">
      <header className={panel.sectionBar}><h2 id="pending-documents">Bekleyen ve hatalı e-belgeler</h2></header>
      <ul className={styles.activity}>{pendingDocuments.map((item) => <li key={item.id}>
        <div><strong>{item.kind === "invoice" ? "e-Fatura" : "e-Arşiv Fatura"}</strong>
          <p>{documentStates[item.state]} · <time dateTime={item.updatedAt}>{documentTime.format(new Date(item.updatedAt))}</time></p>
        </div>
        <div className={styles.links}><Link href={saleLink(branch, item.saleId)}>İlgili satış</Link></div>
      </li>)}</ul>
    </section>}
  </div>;
}
