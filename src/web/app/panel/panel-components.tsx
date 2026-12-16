import type { ReactNode } from "react";
import styles from "./panel.module.css";

export function PanelHeading({
  title, description, source, actions,
}: {
  title: string;
  description: string;
  source?: string;
  actions?: ReactNode;
}) {
  return (
    <header className={styles.pageHeading}>
      <div>
        <h1 className={styles.title}>{title}</h1>
        <p>{description}</p>
      </div>
      {(source || actions) && <div className={styles.headingActions}>
        {source && <span className={styles.sourceLabel}>{source}</span>}
        {actions}
      </div>}
    </header>
  );
}
