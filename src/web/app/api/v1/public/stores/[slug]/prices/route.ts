const headers = { "Cache-Control": "no-store" };

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  if (slug === "." || slug === "..") {
    return new Response(null, { status: 404, headers });
  }

  try {
    const api = process.env.PRICING_API_URL ?? "http://127.0.0.1:5080";
    const url = new URL(`/api/v1/public/stores/${encodeURIComponent(slug)}/prices`, api);
    const response = await fetch(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8_000)]),
    });
    const contentType = response.headers.get("content-type");
    if (!response.ok) {
      return new Response(null, { status: response.status, headers });
    }

    return new Response(await response.text(), {
      status: response.status,
      headers: { ...headers, "Content-Type": contentType ?? "application/json" },
    });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
