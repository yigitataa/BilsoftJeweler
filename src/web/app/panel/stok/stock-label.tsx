"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { code128 } from "./code128";
import panel from "../panel.module.css";
import styles from "./stock.module.css";

export function StockLabel({ barcode, name, onClose }: { barcode: string; name?: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { bars, modules } = code128(barcode);

  useEffect(() => {
    const dialogElement = dialog.current;
    dialogElement?.showModal();
    return () => { dialogElement?.close(); };
  }, []);

  return createPortal(
    <dialog ref={dialog} className={`${panel.dialogTheme} ${styles.labelDialog}`} aria-labelledby="label-title" onClose={onClose} data-stock-label>
      <style>{`
        @media print {
          @page { size: 50mm 25mm; margin: 0; }
          html, body { margin: 0 !important; padding: 0 !important; background: white !important; }
          body > :not([data-stock-label]) { display: none !important; }
          [data-stock-label] { display: block !important; position: static !important; margin: 0 !important;
            padding: 0 !important; border: 0 !important; max-width: none !important; max-height: none !important;
            width: 50mm !important; height: 25mm !important; overflow: hidden !important; box-shadow: none !important; }
          [data-stock-label]::backdrop { display: none !important; }
          [data-stock-label] [data-screen-only] { display: none !important; }
        }
      `}</style>
      <header data-screen-only><h2 id="label-title">Barkod etiketi</h2><p>50 × 25 mm · %100 ölçek</p></header>
      <div className={styles.printLabel} data-testid="stock-label">
        <span>{name ?? "Bilsoft Kuyumculuk"}</span>
        <svg viewBox={`0 0 ${modules} 40`} preserveAspectRatio="none" role="img"
          aria-label={`Code 128 · ${barcode}`} shapeRendering="crispEdges">
          {bars.map(({ x, width }) => <rect key={x} x={x} width={width} y={0} height={40} fill="black" />)}
        </svg>
        <code>{barcode}</code>
      </div>
      <footer data-screen-only>
        <button className={panel.secondaryButton} type="button" onClick={() => dialog.current?.close()}>Kapat</button>
        <button className={panel.primaryButton} type="button" onClick={() => window.print()}>Yazdır</button>
      </footer>
    </dialog>, document.body,
  );
}
