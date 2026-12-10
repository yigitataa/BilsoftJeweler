import { NextRequest } from "next/server";
import { panelApiRequest, panelJson, panelToken, proxyPanelResponse, sameOrigin } from "../../../../../../../lib/panel-auth";

type Context = { params: Promise<{ branchId: string; resource?: string[] }> };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

async function forward(request: NextRequest, { params }: Context) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });
  const { branchId, resource = [] } = await params;
  const [group, kindOrId, id] = resource;
  const read = request.method === "GET";
  const valid = group === "settings" && resource.length === 1 ||
    ["customers", "sales", "purchases"].includes(group) && resource.length === 2 && uuid.test(kindOrId) ||
    read && group === "receipts" && resource.length === 3 && ["sale", "entry", "custody_acceptance", "custody_delivery"].includes(kindOrId) && uuid.test(id);
  if (!/^[1-9]\d{0,18}$/.test(branchId) || !valid) return panelJson(404, { status: "not_found" });

  try {
    const body = read ? undefined : await request.text();
    if (body !== undefined && body.length > (group === "settings" ? 160_000 : 4096)) {
      return panelJson(400, { status: "invalid_request" });
    }
    return await proxyPanelResponse(await panelApiRequest(
      `/api/v1/admin/branches/${branchId}/documents/${resource.join("/")}`, session.token, request.signal,
      body === undefined ? undefined : { method: "POST", body },
    ));
  } catch {
    return panelJson(503, { status: "connection_error" });
  }
}

export const GET = forward;

export function POST(request: NextRequest, context: Context) {
  if (!sameOrigin(request)) return panelJson(403, { status: "invalid_origin" });
  return forward(request, context);
}
