import styles from "./panel-brand.module.css";

export function PanelBrandMark({ compact = false }: { compact?: boolean }) {
  return <span className={styles.mark} data-compact={compact || undefined} aria-hidden="true"><span /></span>;
}
