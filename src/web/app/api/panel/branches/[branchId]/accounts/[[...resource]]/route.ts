import { NextRequest } from "next/server";
import {
  panelJson, panelToken, panelApiRequest, proxyPanelResponse, sameOrigin,
} from "../../../../../../../lib/panel-auth";

type Context = { params: Promise<{ branchId: string; resource?: string[] }> };
const id = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

async function forward(request: NextRequest, { params }: Context) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });

  const { branchId, resource = [] } = await params;
  const [group, key, action] = resource;
  const read = request.method === "GET";
  const valid = read
    ? resource.length === 0 || (resource.length === 2 && group === "parties" && id.test(key))
    : (resource.length === 1 && (group === "parties" || group === "purchases")) ||
      (resource.length === 3 && id.test(key) &&
        ((group === "parties" && action === "opening") || (group === "purchases" && action === "payments") ||
          (group === "sales" && action === "collections")));
  if (!/^[1-9]\d{0,18}$/.test(branchId) || !valid) return panelJson(404, { status: "not_found" });

  try {
    const body = read ? undefined : await request.text();
    if (body !== undefined && body.length > 2_048) return panelJson(400, { status: "invalid_request" });
    const endpoint = [`/api/v1/admin/branches/${branchId}/accounts`, ...resource].join("/");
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
