import { PanelHeading } from "../panel-components";
import { Prices } from "./prices";

export default function PricesPage() {
  return (
    <>
      <PanelHeading
        title="Fiyatlar"
        description="Seçili şubenin has gram satış fiyatı ve makas kuralı."
        source="Kamu fiyat yayını"
      />
      <Prices />
    </>
  );
}
