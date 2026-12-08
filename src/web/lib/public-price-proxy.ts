const headers = { "Cache-Control": "no-store" };

export async function publicPriceProxy(request: Request, slug: string, version: "v1" | "v2") {
  if (slug === "." || slug === "..") return new Response(null, { status: 404, headers });

  try {
    const api = process.env.PRICING_API_URL ?? "http://127.0.0.1:5080";
    const url = new URL(`/api/${version}/public/stores/${encodeURIComponent(slug)}/prices`, api);
    const response = await fetch(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8_000)]),
    });
    if (!response.ok) return new Response(null, { status: response.status, headers });

    return new Response(await response.text(), {
      status: response.status,
      headers: { ...headers, "Content-Type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
