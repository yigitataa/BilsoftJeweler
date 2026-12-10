"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import styles from "./panel.module.css";

const destinations = [
  { href: "/panel", label: "Mağaza Özeti" },
  { href: "/panel/raporlar", label: "Raporlar" },
  { href: "/panel/satis", label: "Hızlı Satış" },
  { href: "/panel/stok", label: "Stok" },
  { href: "/panel/stok-islemleri", label: "Stok İşlemleri" },
  { href: "/panel/kasa", label: "Kasa" },
  { href: "/panel/odemeler", label: "Döviz ve POS" },
  { href: "/panel/cari", label: "Cari Hesaplar" },
  { href: "/panel/altin", label: "Hurda ve Altın Kasası" },
  { href: "/panel/atolye", label: "Emanet ve Atölye" },
  { href: "/panel/fiyatlar", label: "Fiyatlar" },
];

export function PanelNav({ canManageUsers }: { canManageUsers: boolean }) {
  const pathname = usePathname();
  const current = pathname;

  return (
    <nav className={styles.nav} aria-label="Panel gezinmesi">
      {destinations.map(({ href, label }) => (
        <Link key={href} href={href} aria-current={current === href ? "page" : undefined}>
          {label}
        </Link>
      ))}
      {canManageUsers && <Link href="/panel/belgeler" aria-current={current === "/panel/belgeler" ? "page" : undefined}>Belge Ayarları</Link>}
      {canManageUsers && (
        <Link href="/panel/kullanicilar" aria-current={current === "/panel/kullanicilar" ? "page" : undefined}>
          Kullanıcılar
        </Link>
      )}
    </nav>
  );
}
