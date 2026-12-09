import { NextRequest } from "next/server";
import { panelApiRequest, panelJson, panelToken, proxyPanelResponse, sameOrigin } from "../../../../../../../lib/panel-auth";

type Context = { params: Promise<{ branchId: string; action: string }> };

async function forward(request: NextRequest, { params }: Context) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });
  const { branchId, action } = await params;
  const read = request.method === "GET";
  if (!/^[1-9]\d{0,18}$/.test(branchId) || !(action === "currency" || action === "pos-rules" || (!read && action === "fine-settlements"))) {
    return panelJson(404, { status: "not_found" });
  }

  try {
    const body = read ? undefined : await request.text();
    if (body !== undefined && body.length > 4096) return panelJson(400, { status: "invalid_request" });
    const endpoint = `/api/v1/admin/branches/${branchId}/payments/${action}`;
    return await proxyPanelResponse(await panelApiRequest(endpoint, session.token, request.signal,
      body === undefined ? undefined : { method: "POST", body }));
  } catch {
    return panelJson(503, { status: "connection_error" });
  }
}

export const GET = forward;

export function POST(request: NextRequest, context: Context) {
  if (!sameOrigin(request)) return panelJson(403, { status: "invalid_origin" });
  return forward(request, context);
}
