import { NextRequest } from "next/server";
import { endSession, finishLogin, panelJson, readSession, startLogin } from "../../../../lib/panel-auth";

type Context = { params: Promise<{ action: string }> };

export async function GET(request: NextRequest, { params }: Context) {
  switch ((await params).action) {
    case "login": return startLogin(request);
    case "callback": return finishLogin(request);
    case "session": return readSession(request);
    default: return panelJson(404, { status: "not_found" });
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  if ((await params).action === "logout") return endSession(request);
  return panelJson(404, { status: "not_found" });
}
