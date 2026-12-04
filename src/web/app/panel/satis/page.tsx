import { PanelHeading } from "../panel-components";
import { QuickSale } from "./quick-sale";

export default function SalePage() {
  return (
    <>
      <PanelHeading
        title="Hızlı Satış"
        description="Barkodu okutun. Nakit ve varsa cari tutarı kontrol edip satışı onaylayın."
      />
      <QuickSale />
    </>
  );
}
