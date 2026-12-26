"use client";

import { Children, createContext, useContext, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./panel-notice.module.css";

const NoticeTarget = createContext<HTMLElement | null>(null);

export function PanelNotices({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!target) return;
    function dismissLatest(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const modal = document.querySelector("dialog:modal");
      const stack = modal ? modal.querySelector(`.${styles.stack}`) : target;
      const close = stack?.lastElementChild?.querySelector<HTMLButtonElement>("[data-dismiss]");
      if (!close) return;
      event.preventDefault();
      event.stopPropagation();
      close.click();
    }
    document.addEventListener("keydown", dismissLatest, true);
    return () => document.removeEventListener("keydown", dismissLatest, true);
  }, [target]);

  return <NoticeTarget.Provider value={target}>
    {children}
    <div ref={setTarget} className={styles.stack} />
  </NoticeTarget.Provider>;
}

type NoticeProps = ComponentProps<"p"> & {
  guidance?: ReactNode;
  occurrence?: object | number;
  steps?: string[];
  destination?: { href: string; label: string };
  action?: { label: string; run: () => void };
};

export function PanelNotice({ children, role, guidance, action, occurrence, steps, destination, ...props }: NoticeProps) {
  const target = useContext(NoticeTarget);
  const anchor = useRef<HTMLSpanElement>(null);
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const message = Children.toArray(children).filter(value => typeof value === "string" || typeof value === "number").join("");

  useEffect(() => {
    setDismissed(false);
    setDialog(anchor.current?.closest("dialog") ?? null);
  }, [message, role, occurrence]);

  if (role !== "alert") return <p {...props} role={role}>{children}</p>;
  const marker = <span hidden ref={anchor} />;
  if (!target || dismissed) return marker;

  const popup = <div className={styles.popup}>
    <svg className={styles.icon} width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" /><path d="M12 7v6m0 3.5v.1" />
    </svg>
    <div role="alert" className={styles.body}>
      <strong>Uyarı</strong>
      <p id={props.id}>{children}</p>
      {guidance && <p className={styles.guidance}>{guidance}</p>}
      {steps && <ol className={styles.steps}>{steps.map((step, index) => <li key={index}>{step}</li>)}</ol>}
      {destination && <a className={styles.action} href={destination.href} target="_blank" rel="noopener">
        {destination.label}
      </a>}
      {action && <button type="button" className={styles.action} onClick={() => {
        setDismissed(true);
        action.run();
      }}>{action.label}</button>}
    </div>
    <button type="button" data-dismiss className={styles.close} aria-label="Uyarıyı kapat" onClick={() => setDismissed(true)}>
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="m4 4 10 10M14 4 4 14" /></svg>
    </button>
  </div>;

  return <>
    {marker}
    {createPortal(dialog ? <div className={styles.stack}>{popup}</div> : popup, dialog ?? target)}
  </>;
}
