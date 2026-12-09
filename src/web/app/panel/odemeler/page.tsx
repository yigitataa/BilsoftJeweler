import { PanelHeading } from "../panel-components";
import type { PanelQuery } from "../record-links";
import { PaymentDesk } from "./payment-desk";

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<PanelQuery> }) {
  return <>
    <PanelHeading title="Döviz ve POS" description="Şubenin döviz kasasını ve banka/POS komisyon kurallarını yönetin." />
    <PaymentDesk query={await searchParams} />
  </>;
}
