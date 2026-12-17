import Link from "next/link";
import { PanelBrandMark } from "./panel/panel-brand";
import styles from "./home.module.css";

export default function HomePage() {
  return (
    <main className={styles.home}>
      <div className={styles.welcome}>
        <PanelBrandMark />
        <h1>Bilsoft Kuyumculuk</h1>
        <Link className={styles.panelLink} href="/panel">Tezgâh paneline git</Link>
      </div>
    </main>
  );
}
