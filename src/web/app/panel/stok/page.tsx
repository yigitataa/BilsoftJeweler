import { PanelHeading } from "../panel-components";
import type { PanelQuery } from "../record-links";
import { Inventory } from "./inventory";

export default async function StockPage({ searchParams }: { searchParams: Promise<PanelQuery> }) {
  const query = await searchParams;
  return (
    <>
      <PanelHeading title="Stok" description="Ürün kartlarını ve şubenizdeki tekil fiziksel parçaları yönetin."
        source="Şube envanteri" />
      <Inventory query={query} />
    </>
  );
}
