import { PanelHeading } from "../panel-components";
import type { PanelQuery } from "../record-links";
import { QuickSale } from "./quick-sale";

export default async function SalePage({ searchParams }: { searchParams: Promise<PanelQuery> }) {
  const query = await searchParams;
  return (
    <>
      <PanelHeading
        title="Hızlı Satış"
        description="Barkodları okutun, ödeme bileşenlerini kontrol edin ve satışı onaylayın."
      />
      <QuickSale query={query} />
    </>
  );
}
