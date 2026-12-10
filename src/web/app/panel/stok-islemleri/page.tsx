import { PanelHeading } from "../panel-components";
import type { PanelQuery } from "../record-links";
import { StockOperations } from "./stock-operations";

export default async function StockOperationsPage({ searchParams }: { searchParams: Promise<PanelQuery> }) {
  return <>
    <PanelHeading title="Stok işlemleri" description="Barkodla stok sayımı yapın, şubeler arasında parça gönderin ve açılış verisini yükleyin." />
    <StockOperations query={await searchParams} />
  </>;
}
