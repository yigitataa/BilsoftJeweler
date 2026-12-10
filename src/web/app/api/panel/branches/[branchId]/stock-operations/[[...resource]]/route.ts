import { NextRequest } from "next/server";
import { panelJson, panelToken, panelApiRequest, proxyPanelResponse, sameOrigin } from "../../../../../../../lib/panel-auth";

type Context = { params: Promise<{ branchId: string; resource?: string[] }> };
const id = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

async function forward(request: NextRequest, { params }: Context) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });

  const { branchId, resource = [] } = await params;
  const [group, key, action, move] = resource;
  const branchNumber = /^[1-9]\d{0,18}$/;
  const read = request.method === "GET";
  const valid = read
    ? (resource.length === 0 || resource.length === 1 && ["counts", "transfers", "transfer-targets"].includes(group) ||
      resource.length === 2 && group === "counts" && id.test(key) ||
      resource.length === 3 && group === "transfers" && branchNumber.test(key) && id.test(action))
    : (resource.length === 1 && ["counts", "transfers"].includes(group) ||
      resource.length === 2 && group === "opening" && ["preview", "apply"].includes(key) ||
      resource.length === 3 && group === "counts" && id.test(key) && ["scan", "finish", "review", "apply"].includes(action) ||
      resource.length === 4 && group === "transfers" && branchNumber.test(key) && id.test(action) && ["send", "receive"].includes(move));
  if (!branchNumber.test(branchId) || !valid) return panelJson(404, { status: "not_found" });

  try {
    const body = read ? undefined : await request.text();
    if (body !== undefined && body.length > 800_000) return panelJson(400, { status: "invalid_request" });
    const endpoint = [`/api/v1/admin/branches/${branchId}/stock-operations`, ...resource].join("/");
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
