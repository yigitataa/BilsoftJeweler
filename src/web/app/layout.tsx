import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

// Tarayıcı sekmesinde kullanılan varsayılan proje başlığı.
export const metadata: Metadata = {
  title: "Bilsoft Kuyumculuk",
};

// Tüm Next.js sayfalarını ortak HTML gövdesine yerleştirir. lang niteliği belge dilini bildirir.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="tr">
      <body>{children}</body>
    </html>
  );
}
