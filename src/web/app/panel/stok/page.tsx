import { PanelHeading } from "../panel-components";
import { Inventory } from "./inventory";

export default function StockPage() {
  return (
    <>
      <PanelHeading title="Stok" description="Ürün kartlarını ve şubenizdeki tekil fiziksel parçaları yönetin."
        source="Şube envanteri" />
      <Inventory />
    </>
  );
}
