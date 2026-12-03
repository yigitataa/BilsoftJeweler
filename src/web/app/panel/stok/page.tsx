import { PanelHeading } from "../panel-components";
import { StockPreview } from "./stock-preview";

export default function StockPage() {
  return (
    <>
      <PanelHeading title="Stok" description="Örnek ürünlerin ayar, gramaj ve adetlerini karşılaştırın." />
      <StockPreview />
    </>
  );
}
