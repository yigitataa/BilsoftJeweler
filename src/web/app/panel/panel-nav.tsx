"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import styles from "./panel.module.css";

const destinations = [
  { href: "/panel/satis", label: "Hızlı Satış" },
  { href: "/panel/stok", label: "Stok" },
  { href: "/panel/kasa", label: "Kasa" },
  { href: "/panel/cari", label: "Cari Hesaplar" },
  { href: "/panel/altin", label: "Hurda ve Altın Kasası" },
  { href: "/panel/fiyatlar", label: "Fiyatlar" },
];

export function PanelNav() {
  const pathname = usePathname();
  const current = pathname === "/panel" ? "/panel/satis" : pathname;

  return (
    <nav className={styles.nav} aria-label="Panel gezinmesi">
      {destinations.map(({ href, label }) => (
        <Link key={href} href={href} aria-current={current === href ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
