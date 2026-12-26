"use client";

import { PanelNotice } from "../panel-notice";
import Link from "next/link";
import { useEffect, useState } from "react";
import { decimalText } from "../decimal-text";
import { workshopLink } from "../record-links";
import styles from "../panel.module.css";
import { jobState, targetDate } from "./job-forms";
import { useWorkshopRequest, workError, type Job } from "./workshop-api";
import local from "./workshop.module.css";

export function CustomerOrders({ id, branch }: { id: string; branch: string }) {
  const request = useWorkshopRequest();
  const [orders, setOrders] = useState<Job[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    request<Job[]>(`/workshop/customers/${id}`, controller.signal).then(
      jobs => { if (!controller.signal.aborted) setOrders(jobs.filter(job => job.kind === "order")); },
      failure => { if (!controller.signal.aborted) setError(workError(failure)); },
    );
    return () => controller.abort();
  }, [id, request]);
  return <section aria-label="Müşterinin özel siparişleri">
    <h3>Özel siparişler</h3>
    {error && <PanelNotice guidance="Siparişin müşteri kartını ve mevcut durumunu kontrol edin."
      role="alert" className={styles.error}>{error}</PanelNotice>}
    {!error && !orders && <p role="status">Siparişler yükleniyor…</p>}
    {orders?.length === 0 && <p>Özel sipariş yok.</p>}
    {orders && orders.length > 0 && <div className={`${styles.tableArea} ${local.scroll}`} role="region" aria-label="Özel siparişler tablosu" tabIndex={0}><table className={styles.table}>
      <thead><tr><th>Ürün talebi</th><th>Durum</th><th>Hedef teslim</th><th>Kalan</th></tr></thead>
      <tbody>{orders.map(order => <tr key={order.id}>
        <th scope="row"><Link href={workshopLink(branch, order.id)}>{order.description}</Link></th>
        <td>{jobState(order)}</td><td>{order.targetDate && targetDate(order.targetDate)}</td>
        <td>{decimalText(order.remaining, "TL")}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}
