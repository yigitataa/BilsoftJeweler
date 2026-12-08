import { PanelHeading } from "../panel-components";
import { Prices } from "./prices";

export default function PricesPage() {
  return (
    <>
      <PanelHeading
        title="Fiyatlar"
        description="Seçili şubenin alış ve satış fiyatları, güncelliği ve yayın ayarları."
        source="Kamu fiyat yayını"
      />
      <Prices />
    </>
  );
}
