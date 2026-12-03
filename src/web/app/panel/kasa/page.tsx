import { PanelHeading } from "../panel-components";
import { CashPreview } from "./cash-preview";

export default function CashPage() {
  return (
    <>
      <PanelHeading title="Kasa" description="Örnek nakit hareketlerini ve sayım farkını inceleyin." />
      <CashPreview />
    </>
  );
}
