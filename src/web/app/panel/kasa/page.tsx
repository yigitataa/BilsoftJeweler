import { PanelHeading } from "../panel-components";
import type { PanelQuery } from "../record-links";
import { CashRegister } from "./cash-register";

export default async function CashPage({ searchParams }: { searchParams: Promise<PanelQuery> }) {
  const query = await searchParams;
  return (
    <>
      <PanelHeading title="Kasa" description="Şubenin TL hareketlerini kaydedin ve gün sonunda nakit sayımını tamamlayın."
        source="Şube kasası" />
      <CashRegister query={query} />
    </>
  );
}
