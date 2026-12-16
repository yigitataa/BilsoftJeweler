"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId } from "react";
import styles from "./panel.module.css";

const groups = [
  { title: "Günlük işlemler", links: [
    ["/panel", "Mağaza Özeti"], ["/panel/satis", "Hızlı Satış"], ["/panel/kasa", "Kasa"],
    ["/panel/odemeler", "Döviz ve POS"], ["/panel/cari", "Cari Hesaplar"],
  ] },
  { title: "Stok ve atölye", links: [
    ["/panel/stok", "Stok"], ["/panel/stok-islemleri", "Stok İşlemleri"],
    ["/panel/altin", "Hurda ve Altın Kasası"], ["/panel/atolye", "Emanet ve Atölye"],
  ] },
  { title: "Raporlama", links: [["/panel/raporlar", "Raporlar"]] },
  { title: "Ayarlar", links: [
    ["/panel/fiyatlar", "Fiyatlar"], ["/panel/belgeler", "Belge Ayarları", true],
    ["/panel/kullanicilar", "Kullanıcılar", true],
  ] },
] as const;

export function PanelNav({ canManageUsers, onNavigate }: { canManageUsers: boolean; onNavigate: () => void }) {
  const pathname = usePathname();
  const navId = useId();

  return (
    <nav className={styles.nav} aria-label="Panel gezinmesi">
      {groups.map(({ title, links }, index) => {
        const titleId = `${navId}-${index}`;
        return <div className={styles.navGroup} key={title}>
          <h2 id={titleId}>{title}</h2>
          <ul aria-labelledby={titleId}>
            {links.map(([href, label, restricted]) => (!restricted || canManageUsers) &&
              <li key={href}><Link href={href} aria-current={pathname === href ? "page" : undefined} onNavigate={onNavigate}>
                {label}
              </Link></li>)}
          </ul>
        </div>;
      })}
    </nav>
  );
}
