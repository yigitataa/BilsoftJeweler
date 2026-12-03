import { PanelHeading } from "../panel-components";
import { SalePreview } from "./sale-preview";

export default function SalePage() {
  return (
    <>
      <PanelHeading
        title="Hızlı Satış"
        description="Barkodla örnek ürün ekleyin ve ödeme özetini inceleyin."
      />
      <SalePreview />
    </>
  );
}
