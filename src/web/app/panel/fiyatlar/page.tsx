import { PanelHeading } from "../panel-components";
import { Prices } from "./prices";

export default function PricesPage() {
  return (
    <>
      <PanelHeading
        title="Fiyatlar"
        description="Has gram altının yayımlanan satış fiyatı ve güncellik bilgisi."
        source="Kamu fiyat yayını"
      />
      <Prices />
    </>
  );
}
