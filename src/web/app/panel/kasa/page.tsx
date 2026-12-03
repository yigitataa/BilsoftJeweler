import { PanelHeading } from "../panel-components";
import { CashRegister } from "./cash-register";

export default function CashPage() {
  return (
    <>
      <PanelHeading title="Kasa" description="Şubenin TL hareketlerini kaydedin ve gün sonunda nakit sayımını tamamlayın."
        source="Şube kasası" />
      <CashRegister />
    </>
  );
}
