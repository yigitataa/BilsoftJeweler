import { PanelHeading } from "../panel-components";
import type { PanelQuery } from "../record-links";
import { QuickSale } from "./quick-sale";

export default async function SalePage({ searchParams }: { searchParams: Promise<PanelQuery> }) {
  const query = await searchParams;
  return (
    <>
      <PanelHeading
        title="Hızlı Satış"
        description="Barkodu okutun. Nakit ve varsa cari tutarı kontrol edip satışı onaylayın."
      />
      <QuickSale query={query} />
    </>
  );
}
