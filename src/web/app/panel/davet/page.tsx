"use client";

import { ClaimInvitation } from "./claim-invitation";
import { usePanelBranch } from "../panel-session";

export default function InvitationPage() {
  const { refreshSession } = usePanelBranch();
  return <ClaimInvitation onClaim={refreshSession} />;
}
