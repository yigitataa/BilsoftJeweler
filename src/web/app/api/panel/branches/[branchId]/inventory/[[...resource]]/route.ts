import { NextRequest } from "next/server";
import {
  panelJson, panelToken, panelApiRequest, proxyPanelResponse, sameOrigin,
} from "../../../../../../../lib/panel-auth";

type Context = { params: Promise<{ branchId: string; resource?: string[] }> };

async function forward(request: NextRequest, { params }: Context) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });

  const { branchId, resource = [] } = await params;
  const path = resource.join("/");
  const read = request.method === "GET";
  const tvItem = /^tv\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(path);
  const validPath = read ? (path === "" || path === "tv" || tvItem || /^pieces\/BK-D[0-9]{6}(?:[0-9]{2}){0,3}(?:\/label)?$/.test(path)) :
    (tvItem || path === "products" || path === "pieces");
  if (!/^[1-9]\d{0,18}$/.test(branchId) || !validPath) return panelJson(404, { status: "not_found" });

  try {
    const limit = tvItem ? 4_100_000 : 2_048;
    if (!read && Number(request.headers.get("content-length")) > limit) return panelJson(413, { status: "too_large" });
    const payload = read ? undefined : await request.text();
    if (payload !== undefined && payload.length > limit) return panelJson(400, { status: "invalid_request" });

    const endpoint = `/api/v1/admin/branches/${branchId}/inventory${path ? "/" + path : ""}`;
    const response = await panelApiRequest(endpoint, session.token, request.signal,
      payload === undefined ? undefined : { method: "POST", body: payload });
    return await proxyPanelResponse(response);
  } catch {
    return panelJson(503, { status: "connection_error" });
  }
}

export const GET = forward;

export function POST(request: NextRequest, context: Context) {
  if (!sameOrigin(request)) return panelJson(403, { status: "invalid_origin" });
  return forward(request, context);
}
