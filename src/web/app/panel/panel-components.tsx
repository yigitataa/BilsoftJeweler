import styles from "./panel.module.css";

export function PanelHeading({
  title, description, source = "Sentetik veri",
}: {
  title: string;
  description: string;
  source?: string;
}) {
  return (
    <header className={styles.pageHeading}>
      <div>
        <h1 className={styles.title}>{title}</h1>
        <p>{description}</p>
      </div>
      <span className={styles.sourceLabel}>{source}</span>
    </header>
  );
}
