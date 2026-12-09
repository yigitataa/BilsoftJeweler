import { PanelHeading } from "../panel-components";
import { UserDirectory } from "./user-directory";

export default function UsersPage() {
  return (
    <>
      <PanelHeading title="Kullanıcılar" description="Mevcut hesapların İşletme Yöneticisi rolünü ve erişimini yönetin." />
      <UserDirectory />
    </>
  );
}
