import { NextRequest } from "next/server";
import { panelJson, panelToken, panelApiRequest, proxyPanelResponse, sameOrigin } from "../../../../../../lib/panel-auth";

type Context = { params: Promise<{ branchId: string }> };

async function forward(request: NextRequest, { params }: Context) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });
  const { branchId } = await params;
  if (!/^[1-9]\d{0,18}$/.test(branchId)) return panelJson(404, { status: "not_found" });

  try {
    const body = request.method === "PUT" ? await request.text() : undefined;
    if (body !== undefined && body.length > 1_024) return panelJson(400, { status: "invalid_request" });
    const response = await panelApiRequest(`/api/v1/admin/branches/${branchId}/price-rule`, session.token, request.signal,
      body === undefined ? undefined : { method: "PUT", body });
    return await proxyPanelResponse(response, true);
  } catch {
    return panelJson(503, { status: "connection_error" });
  }
}

export const GET = forward;

export function PUT(request: NextRequest, context: Context) {
  if (!sameOrigin(request)) return panelJson(403, { status: "invalid_origin" });
  return forward(request, context);
}
