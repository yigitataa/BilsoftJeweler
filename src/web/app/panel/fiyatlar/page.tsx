import { PanelHeading } from "../panel-components";
import { publicHub } from "../../../lib/public-hub";
import { Prices } from "./prices";

export const dynamic = "force-dynamic";

export default function PricesPage() {
  return (
    <>
      <PanelHeading
        title="Fiyatlar"
        description="Seçili şubenin alış ve satış fiyatları, güncelliği ve yayın ayarları."
        source="Kamu fiyat yayını"
      />
      <Prices hubUrl={publicHub()} />
    </>
  );
}
