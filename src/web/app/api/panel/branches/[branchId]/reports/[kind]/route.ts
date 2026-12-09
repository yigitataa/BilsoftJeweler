import { NextRequest } from "next/server";
import { panelApiRequest, panelJson, panelToken, proxyPanelResponse } from "../../../../../../../lib/panel-auth";

export async function GET(request: NextRequest, { params }: { params: Promise<{ branchId: string; kind: string }> }) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });
  const { branchId, kind } = await params;
  if (!/^[1-9]\d{0,18}$/.test(branchId) || !/^(sales|purchases|stock|cash|accounts)$/.test(kind)) {
    return panelJson(404, { status: "not_found" });
  }
  const query = new URLSearchParams();
  for (const key of ["period", "from", "to", "party"]) {
    const values = request.nextUrl.searchParams.getAll(key);
    if (values.length > 1) return panelJson(400, { status: "invalid_report_filter" });
    if (values[0]) query.set(key, values[0]);
  }
  try {
    return await proxyPanelResponse(await panelApiRequest(
      `/api/v1/admin/branches/${branchId}/reports/${kind}?${query}`, session.token, request.signal,
    ));
  } catch {
    return panelJson(503, { status: "connection_error" });
  }
}
