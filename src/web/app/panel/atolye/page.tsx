import { PanelHeading } from "../panel-components";
import type { PanelQuery } from "../record-links";
import { WorkshopDesk } from "./workshop-desk";

export default async function WorkshopPage({ searchParams }: { searchParams: Promise<PanelQuery> }) {
  return <>
    <PanelHeading title="Emanet ve Atölye" description="Müşteri emanetleri, tamir, hurda dönüşümü ve özel siparişler." />
    <WorkshopDesk query={await searchParams} />
  </>;
}
