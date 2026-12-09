import { PanelHeading } from "../panel-components";
import type { PanelQuery } from "../record-links";
import { Accounts } from "./accounts";

export default async function AccountsPage({ searchParams }: { searchParams: Promise<PanelQuery> }) {
  const query = await searchParams;
  return <>
    <PanelHeading title="Cari Hesaplar" description="Müşteri ve tedarikçi ekstrelerini, alımları ve açık borçları yönetin." />
    <Accounts query={query} />
  </>;
}
