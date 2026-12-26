import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { PanelNotices } from "./panel-notice";
import { PanelSession } from "./panel-session";
import { PanelSignIn } from "./panel-sign-in";

export const metadata: Metadata = {
  title: "Tezgâh paneli | Bilsoft Kuyumculuk",
  description: "Bilsoft Kuyumculuk tezgâh paneli.",
};

export default function PanelLayout({ children }: { children: ReactNode }) {
  return <PanelNotices><Suspense fallback={<PanelSignIn state="loading" />}><PanelSession>{children}</PanelSession></Suspense></PanelNotices>;
}
