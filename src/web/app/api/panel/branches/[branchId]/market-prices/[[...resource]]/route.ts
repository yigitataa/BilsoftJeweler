import { NextRequest } from "next/server";
import { panelJson, panelToken, panelApiRequest, proxyPanelResponse, sameOrigin } from "../../../../../../../lib/panel-auth";

type Context = { params: Promise<{ branchId: string; resource?: string[] }> };

async function forward(request: NextRequest, { params }: Context) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });
  const { branchId, resource = [] } = await params;
  const read = request.method === "GET";
  const [action] = resource;
  const valid = read ? resource.length === 0 :
    resource.length === 1 && (action === "manual" || action === "selection");
  if (!/^[1-9]\d{0,18}$/.test(branchId) || !valid) return panelJson(404, { status: "not_found" });

  try {
    const body = read ? undefined : await request.text();
    if (body !== undefined && body.length > 4_096) return panelJson(400, { status: "invalid_request" });
    const endpoint = [`/api/v1/admin/branches/${branchId}/market-prices`, ...resource].join("/");
    return await proxyPanelResponse(await panelApiRequest(endpoint, session.token, request.signal,
      body === undefined ? undefined : { method: "PUT", body }));
  } catch {
    return panelJson(503, { status: "connection_error" });
  }
}

export const GET = forward;

export function PUT(request: NextRequest, context: Context) {
  if (!sameOrigin(request)) return panelJson(403, { status: "invalid_origin" });
  return forward(request, context);
}
