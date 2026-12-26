import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const callbackPath = "/api/panel/callback";
const branchesPath = "/api/v1/admin/branches";
const tokenChunkSize = 3_000;
const tokenChunks = 4;
const loginLifetime = 600;

function httpsUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || !value) return;
  const url = URL.parse(value);
  if (url?.protocol === "https:" && !url.username && !url.password && !url.hash) return url;
}

function loopbackProviderUrl(value: unknown) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (url?.protocol === "http:" && url.hostname === "127.0.0.1" && url.port &&
      !url.username && !url.password && !url.hash) return url;
}

function panelOrigin() {
  const url = URL.parse(process.env.PANEL_ORIGIN ?? "http://127.0.0.1:3000");
  if (!url || url.href !== url.origin + "/") return;
  if (url.protocol === "https:" || (url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]"))) return url;
}

function returnPath(value: unknown) {
  if (typeof value === "string" && /^\/panel\/raporlar(?:\?[\w%+&=.-]{1,500})?$/.test(value)) return value;
  return typeof value === "string" && /^\/panel(?:\/(?:satis|stok|stok-islemleri|kasa|cari|altin|fiyatlar|kullanicilar))?$/.test(value) ? value : "/panel";
}

export function panelJson(status: number, body: object) {
  return NextResponse.json(body, { status, headers });
}

export function sameOrigin(request: NextRequest) {
  const origin = panelOrigin()?.origin;
  return Boolean(origin && request.headers.get("origin") === origin);
}

function redirect(url: URL) {
  return NextResponse.redirect(url, { status: 303, headers });
}

function cookieName(origin: URL, name: string) {
  return (origin.protocol === "https:" ? "__Host-" : "") + "bilsoft-panel-" + name;
}

function setCookie(response: NextResponse, origin: URL, name: string, value: string, maxAge: number) {
  const secure = origin.protocol === "https:";
  response.cookies.set(cookieName(origin, name), value, {
    httpOnly: true, sameSite: "lax", secure, path: secure ? "/" : "/api/panel", maxAge,
  });
}

function writeToken(response: NextResponse, origin: URL, token = "", maxAge = 0) {
  for (let index = 0; index < tokenChunks; index++) {
    const chunk = token.slice(index * tokenChunkSize, (index + 1) * tokenChunkSize);
    setCookie(response, origin, `session-${index}`, chunk, chunk ? maxAge : 0);
  }
}

function tokenExpiry(token: string): number {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return 0;
  try {
    const { exp } = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return Number.isSafeInteger(exp * 1_000) && typeof exp === "number" ? exp * 1_000 : 0;
  } catch {
    return 0;
  }
}

export function panelToken(request: NextRequest) {
  const origin = panelOrigin();
  if (!origin) return;
  let token = "";
  for (let index = 0; index < tokenChunks; index++) {
    token += request.cookies.get(cookieName(origin, `session-${index}`))?.value ?? "";
  }
  const expiresAt = tokenExpiry(token);
  if (expiresAt > Date.now()) return { token, expiresAt };
}

function settledFetch(url: URL, signal: AbortSignal, options?: RequestInit) {
  return fetch(url, {
    ...options, cache: "no-store", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
  });
}

export function panelApiRequest(path: string, token: string, signal: AbortSignal,
  write?: { method: "POST" | "PUT"; body: string }) {
  const api = process.env.PRICING_API_URL ?? "http://127.0.0.1:5080";
  return settledFetch(new URL(path, api), signal, {
    method: write?.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, ...(write ? { "Content-Type": "application/json" } : {}) },
    body: write?.body,
  });
}

export async function proxyPanelResponse(response: Response, preserveRuleDecimals = false) {
  let body = await response.text();
  if (preserveRuleDecimals && body && response.headers.get("Content-Type")?.startsWith("application/json")) {
    // Preserve bigint versions and decimal spreads across the JavaScript boundary.
    body = JSON.stringify(JSON.parse(body, (key, value, context?: { source?: string }) =>
      typeof value === "number" && (key === "ruleVersion" || key === "spread" || key === "publicationVersion")
        ? context?.source ?? String(value) : value,
    ));
  }
  return new Response(body || null, {
    status: response.status,
    headers: { ...headers, "Content-Type": response.headers.get("Content-Type") ?? "application/json" },
  });
}

function loopbackFixture() {
  const origin = panelOrigin();
  return process.env.PANEL_FIXTURE_LOOPBACK === "1" &&
    process.env.PANEL_OIDC_CLIENT_ID?.trim() === "bilsoft-panel-fixture" &&
    origin?.protocol === "http:" && origin.hostname === "127.0.0.1" &&
    Boolean(loopbackProviderUrl(process.env.PRICING_API_URL)) && !process.env.PANEL_OIDC_CLIENT_SECRET;
}

function demoCredentialsEnabled() {
  return process.env.PANEL_FIXTURE_CREDENTIAL_LOGIN === "1" && loopbackFixture() &&
    Boolean(loopbackProviderUrl(panelOrigin()?.href) && loopbackProviderUrl(process.env.PANEL_OIDC_ISSUER));
}

async function provider(signal: AbortSignal) {
  const clientId = process.env.PANEL_OIDC_CLIENT_ID?.trim();
  const issuer = httpsUrl(process.env.PANEL_OIDC_ISSUER) ??
    (loopbackFixture() ? loopbackProviderUrl(process.env.PANEL_OIDC_ISSUER) : undefined);
  if (!issuer || issuer.search || !clientId) return;
  const metadata = await settledFetch(new URL(issuer.href.replace(/\/$/, "") + "/.well-known/openid-configuration"), signal);
  if (!metadata.ok) throw new Error("Discovery unavailable");
  const info = await metadata.json();
  const endpoint = (value: unknown) => {
    if (issuer.protocol === "https:") return httpsUrl(value);
    const url = loopbackProviderUrl(value);
    if (url?.origin === issuer.origin) return url;
  };
  const authorization = endpoint(info.authorization_endpoint);
  const token = endpoint(info.token_endpoint);
  if (info.issuer !== process.env.PANEL_OIDC_ISSUER || !authorization || !token) throw new Error("Invalid discovery");
  return { authorization, token, clientId };
}

function failedLogin(origin: URL, path: string, reason: string) {
  const url = new URL(path, origin);
  url.searchParams.set("oturum", reason);
  return redirect(url);
}

async function authorizationRequest(request: NextRequest, origin: URL, path: string) {
  const login = await provider(request.signal);
  if (!login) return;
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const params = login.authorization.searchParams;
  params.set("response_type", "code");
  params.set("client_id", login.clientId);
  params.set("redirect_uri", new URL(callbackPath, origin).href);
  params.set("scope", process.env.PANEL_OIDC_SCOPE?.trim() || "openid");
  params.set("prompt", "login");
  params.set("state", state);
  params.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  params.set("code_challenge_method", "S256");
  const resource = process.env.PANEL_OIDC_RESOURCE;
  if (resource) params.set("resource", resource);

  const flow = { state, verifier, path, expiresAt: Date.now() + loginLifetime * 1_000 };
  return { authorization: login.authorization, flow };
}

function loginRedirect(origin: URL, location: URL, flow: { state: string; verifier: string; path: string; expiresAt: number }) {
  const response = redirect(location);
  setCookie(response, origin, "login", Buffer.from(JSON.stringify(flow)).toString("base64url"), loginLifetime);
  return response;
}

export async function startLogin(request: NextRequest) {
  const origin = panelOrigin();
  if (!origin) return panelJson(503, { status: "login_unavailable" });
  const path = returnPath(request.nextUrl.searchParams.get("returnTo"));
  if (demoCredentialsEnabled()) return redirect(new URL(path, origin));
  try {
    const login = await authorizationRequest(request, origin, path);
    if (!login) return failedLogin(origin, path, "yapilandirma");
    return loginRedirect(origin, login.authorization, login.flow);
  } catch {
    return failedLogin(origin, path, "baglanti");
  }
}

export async function startDemoLogin(request: NextRequest) {
  const origin = panelOrigin();
  if (!origin || !demoCredentialsEnabled()) return panelJson(404, { status: "not_found" });
  if (!sameOrigin(request)) return panelJson(403, { status: "invalid_origin" });
  const path = returnPath(request.nextUrl.searchParams.get("returnTo"));
  const length = Number(request.headers.get("content-length"));
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded") ||
    !Number.isSafeInteger(length) || length < 1 || length > 4096) {
    return failedLogin(origin, path, "parola");
  }

  try {
    const fields = await request.formData();
    const email = fields.get("email");
    const password = fields.get("password");
    if (typeof email !== "string" || !email || email.length > 254 ||
      typeof password !== "string" || !password || password.length > 256) {
      return failedLogin(origin, path, "parola");
    }

    const login = await authorizationRequest(request, origin, path);
    if (!login) return failedLogin(origin, path, "yapilandirma");
    const result = await settledFetch(login.authorization, request.signal, {
      method: "POST", body: new URLSearchParams({ email, password }),
    });
    if (result.status === 401) return failedLogin(origin, path, "parola");
    if (!result.ok) return failedLogin(origin, path, "baglanti");
    const { code } = await result.json();
    if (typeof code !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(code)) {
      return failedLogin(origin, path, "baglanti");
    }
    const callback = new URL(callbackPath, origin);
    callback.searchParams.set("code", code);
    callback.searchParams.set("state", login.flow.state);
    return loginRedirect(origin, callback, login.flow);
  } catch {
    return failedLogin(origin, path, "baglanti");
  }
}

function readFlow(request: NextRequest, origin: URL) {
  const cookie = request.cookies.get(cookieName(origin, "login"))?.value;
  if (!cookie) return;
  try {
    const flow = JSON.parse(Buffer.from(cookie, "base64url").toString("utf8"));
    if (typeof flow.state === "string" && /^[A-Za-z0-9_-]{43}$/.test(flow.state) &&
      typeof flow.verifier === "string" && /^[A-Za-z0-9_-]{43}$/.test(flow.verifier) &&
      Number.isSafeInteger(flow.expiresAt) && flow.expiresAt > Date.now()) {
      return { state: flow.state as string, verifier: flow.verifier as string, path: returnPath(flow.path) };
    }
  } catch {
    return;
  }
}

export async function finishLogin(request: NextRequest) {
  const origin = panelOrigin();
  if (!origin) return panelJson(503, { status: "login_unavailable" });
  const flow = readFlow(request, origin);
  const path = flow?.path ?? "/panel";
  const params = request.nextUrl.searchParams;
  const state = params.get("state");
  const code = params.get("code");

  const finish = (response: NextResponse) => {
    setCookie(response, origin, "login", "", 0);
    return response;
  };

  if (!flow || !state || !/^[A-Za-z0-9_-]{43}$/.test(state) ||
      !timingSafeEqual(Buffer.from(state), Buffer.from(flow.state)) || !code || params.has("error") ||
      (params.has("iss") && params.get("iss") !== process.env.PANEL_OIDC_ISSUER)) {
    return finish(failedLogin(origin, path, "gecersiz"));
  }

  try {
    const login = await provider(request.signal);
    if (!login) return finish(failedLogin(origin, path, "yapilandirma"));
    const body = new URLSearchParams({
      grant_type: "authorization_code", code, redirect_uri: new URL(callbackPath, origin).href,
      code_verifier: flow.verifier,
    });
    const secret = process.env.PANEL_OIDC_CLIENT_SECRET;
    const resource = process.env.PANEL_OIDC_RESOURCE;
    if (resource) body.set("resource", resource);
    const credentials = new Headers();
    if (secret) {
      // OAuth's Basic authentication form-encodes both values before base64 encoding.
      const encode = (value: string) => new URLSearchParams({ value }).toString().slice(6);
      credentials.set("Authorization", "Basic " + Buffer.from(encode(login.clientId) + ":" + encode(secret)).toString("base64"));
    } else {
      body.set("client_id", login.clientId);
    }
    const exchange = await settledFetch(login.token, request.signal, { method: "POST", headers: credentials, body });
    if (!exchange.ok) return finish(failedLogin(origin, path, exchange.status >= 500 ? "baglanti" : "gecersiz"));
    const result = await exchange.json();
    const token = result.access_token;
    if (typeof token !== "string" || token.length > tokenChunkSize * tokenChunks ||
      typeof result.token_type !== "string" || result.token_type.toLowerCase() !== "bearer") {
      return finish(failedLogin(origin, path, "gecersiz"));
    }
    const expiresAt = tokenExpiry(token);
    if (expiresAt <= Date.now()) return finish(failedLogin(origin, path, "gecersiz"));

    // The API verifies the signing key, issuer, audience, lifetime and subject before a panel cookie is issued.
    const check = await panelApiRequest(branchesPath, token, request.signal);
    if (!check.ok) return finish(failedLogin(origin, path, check.status === 401 ? "gecersiz" : "baglanti"));
    const maxAge = Math.floor((expiresAt - Date.now()) / 1_000);
    if (maxAge <= 0) return finish(failedLogin(origin, path, "gecersiz"));
    const response = finish(redirect(new URL(path, origin)));
    writeToken(response, origin, token, maxAge);
    return response;
  } catch {
    return finish(failedLogin(origin, path, "baglanti"));
  }
}

export async function readSession(request: NextRequest) {
  const loginMode = demoCredentialsEnabled() ? { demoCredentials: true } : {};
  const session = panelToken(request);
  if (!session) return panelJson(401, { status: "signed_out", ...loginMode });
  try {
    const [response, scopes] = await Promise.all([
      panelApiRequest(branchesPath, session.token, request.signal),
      panelApiRequest("/api/v1/admin/access/scopes", session.token, request.signal).catch(() => undefined),
    ]);
    if (!response.ok) return panelJson(response.status === 401 ? 401 : 503, { status: "session_unavailable", ...loginMode });
    const branches: unknown = await response.json();
    const manageableBusinesses: unknown = scopes?.ok ? await scopes.json() : [];
    const { iss, sub } = JSON.parse(Buffer.from(session.token.split(".")[1], "base64url").toString("utf8"));
    const draftOwner = createHash("sha256").update(sub ? JSON.stringify([iss, sub]) : session.token).digest("hex");
    return panelJson(200, { draftOwner, expiresInMs: session.expiresAt - Date.now(), branches, manageableBusinesses, ...loginMode });
  } catch {
    return panelJson(503, { status: "session_unavailable" });
  }
}

export function endSession(request: NextRequest) {
  const origin = panelOrigin();
  if (!origin || !sameOrigin(request)) return panelJson(403, { status: "invalid_origin" });
  const response = panelJson(200, { status: "signed_out" });
  writeToken(response, origin);
  setCookie(response, origin, "login", "", 0);
  return response;
}
