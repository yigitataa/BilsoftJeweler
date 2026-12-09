import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { PanelSession } from "./panel-session";

export const metadata: Metadata = {
  title: "Tezgâh paneli | Bilsoft Kuyumculuk",
  description: "Bilsoft Kuyumculuk tezgâh paneli.",
};

export default function PanelLayout({ children }: { children: ReactNode }) {
  return <Suspense fallback={<p role="status">Oturum denetleniyor…</p>}><PanelSession>{children}</PanelSession></Suspense>;
}
