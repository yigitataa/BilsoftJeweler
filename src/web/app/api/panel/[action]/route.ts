import { NextRequest } from "next/server";
import { endSession, finishLogin, panelJson, readSession, startDemoLogin, startLogin } from "../../../../lib/panel-auth";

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
  switch ((await params).action) {
    case "login": return startDemoLogin(request);
    case "logout": return endSession(request);
    default: return panelJson(404, { status: "not_found" });
  }
}
