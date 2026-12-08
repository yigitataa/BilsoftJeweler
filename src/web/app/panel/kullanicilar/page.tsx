import { PanelHeading } from "../panel-components";
import { UserDirectory } from "./user-directory";

export default function UsersPage() {
  return (
    <>
      <PanelHeading title="Kullanıcılar ve Roller" description="İşletme üyelerini ve şube erişimlerini yönetin." />
      <UserDirectory />
    </>
  );
}
