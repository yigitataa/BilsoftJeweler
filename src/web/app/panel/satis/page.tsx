import { PanelHeading } from "../panel-components";
import { QuickSale } from "./quick-sale";

export default function SalePage() {
  return (
    <>
      <PanelHeading
        title="Hızlı Satış"
        description="Barkodu okutun, sabit satış tutarını kontrol edin ve nakit tahsilatı onaylayın."
      />
      <QuickSale />
    </>
  );
}
