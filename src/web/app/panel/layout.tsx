import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PanelNav } from "./panel-nav";
import styles from "./panel.module.css";

export const metadata: Metadata = {
  title: "Tezgâh paneli | Bilsoft Kuyumculuk",
  description: "Bilsoft Kuyumculuk tezgâh arayüzünün sentetik işlem önizlemesi.",
};

export default function PanelLayout({ children }: { children: ReactNode }) {
  return (
    <div className={styles.shell}>
      <a className={styles.skipLink} href="#panel-content">İçeriğe geç</a>
      <aside className={styles.sidebar} aria-label="Panel menüsü">
        <Link className={styles.brand} href="/panel" aria-label="Bilsoft Kuyumculuk paneli">
          <span className={styles.brandMark} aria-hidden="true"><span /></span>
          <span className={styles.brandName}>Bilsoft <span className={styles.brandSuffix}>Kuyumculuk</span></span>
        </Link>
        <PanelNav />
        <span className={styles.previewBadge}>Tezgâh önizlemesi</span>
      </aside>
      <main className={styles.main} id="panel-content" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
