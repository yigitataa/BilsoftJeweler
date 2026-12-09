import { PanelHeading } from "../panel-components";
import type { PanelQuery } from "../record-links";
import { GoldDesk } from "./gold-desk";

export default async function GoldPage({ searchParams }: { searchParams: Promise<PanelQuery> }) {
  return <>
    <PanelHeading title="Hurda ve Altın Kasası" description="Hurda alımı ve takası kaydedin, şubenin has gram hareketlerini izleyin." />
    <GoldDesk query={await searchParams} />
  </>;
}
