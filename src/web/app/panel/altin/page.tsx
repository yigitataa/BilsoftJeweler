import { PanelHeading } from "../panel-components";
import { GoldDesk } from "./gold-desk";

export default function GoldPage() {
  return <>
    <PanelHeading title="Hurda ve Altın Kasası" description="Hurda alımı ve takası kaydedin, şubenin has gram hareketlerini izleyin." />
    <GoldDesk />
  </>;
}
