import { NextRequest } from "next/server";
import { panelApiRequest, panelJson, panelToken, proxyPanelResponse, sameOrigin } from "../../../../../lib/panel-auth";

type Context = { params: Promise<{ resource?: string[] }> };
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validRoute(segments: string[], method: string) {
  const [group, business, section, user, action] = segments;
  if (method === "POST" && segments.length === 1 && group === "claim") return true;
  if (group !== "businesses" || !business || !guid.test(business)) return false;
  if (method === "GET") return segments.length === 2;
  if (method === "POST" && segments.length === 3 && section === "invitations") return true;
  if (section !== "users" || !user || !guid.test(user)) return false;
  if (method === "PUT") return segments.length === 4;
  return method === "POST" && segments.length === 5 && (action === "disable" || action === "renew");
}

async function forward(request: NextRequest, { params }: Context) {
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out" });
  const { resource = [] } = await params;
  if (!validRoute(resource, request.method)) return panelJson(404, { status: "not_found" });
  const method = request.method === "POST" ? "POST" : request.method === "PUT" ? "PUT" : null;
  if (method && !sameOrigin(request)) return panelJson(403, { status: "invalid_origin" });
  try {
    const body = method ? await request.text() : "";
    if (body.length > 32_768) return panelJson(400, { status: "invalid_request" });
    const response = await panelApiRequest("/api/v1/admin/access/" + resource.join("/"), session.token,
      request.signal, method ? { method, body } : undefined);
    return await proxyPanelResponse(response);
  } catch {
    return panelJson(503, { status: "connection_error" });
  }
}
export const GET = forward;
export const POST = forward;
export const PUT = forward;
