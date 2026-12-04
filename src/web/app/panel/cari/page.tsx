import { PanelHeading } from "../panel-components";
import { Accounts } from "./accounts";

export default function AccountsPage() {
  return <>
    <PanelHeading title="Cari Hesaplar" description="Müşteri ve tedarikçi ekstrelerini, alımları ve açık borçları yönetin." />
    <Accounts />
  </>;
}
