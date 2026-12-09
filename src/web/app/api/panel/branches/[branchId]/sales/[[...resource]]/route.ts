import { NextRequest } from "next/server";
import {
  panelJson, panelToken, panelApiRequest, proxyPanelResponse, sameOrigin,
} from "../../../../../../../lib/panel-auth";

type Context = { params: Promise<{ branchId: string; resource?: string[] }> };
const saleId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

async function forward(request: NextRequest, { params }: Context) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });

  const { branchId, resource = [] } = await params;
  const read = request.method === "GET";
  const validResource = resource.length === 0 || (!read && resource.length === 1 && resource[0] === "payment-quote") || (saleId.test(resource[0]) &&
    (read ? resource.length === 1 : resource.length === 2 && resource[1] === "refund"));
  if (!/^[1-9]\d{0,18}$/.test(branchId) || !validResource) return panelJson(404, { status: "not_found" });

  try {
    const body = read ? undefined : await request.text();
    if (body !== undefined && body.length > (resource.length <= 1 ? 32_768 : 2_048)) {
      return panelJson(400, { status: "invalid_request" });
    }
    const confirmed = resource[1] === "refund" && request.nextUrl.searchParams.get("posRefundApproved") === "true";
    const endpoint = [`/api/v1/admin/branches/${branchId}/sales`, ...resource].join("/") + (confirmed ? "?posRefundApproved=true" : "");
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
