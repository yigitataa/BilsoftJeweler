import { NextRequest } from "next/server";
import { panelApiRequest, panelJson, panelToken, proxyPanelResponse } from "../../../../../../lib/panel-auth";

export async function GET(request: NextRequest, { params }: { params: Promise<{ branchId: string }> }) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });
  const { branchId } = await params;
  if (!/^[1-9]\d{0,18}$/.test(branchId)) return panelJson(404, { status: "not_found" });
  try {
    return await proxyPanelResponse(await panelApiRequest(
      `/api/v1/admin/branches/${branchId}/store-day`, session.token, request.signal,
    ));
  } catch {
    return panelJson(503, { status: "connection_error" });
  }
}
