export async function GET(request: Request, { params }: { params: Promise<{ slug: string; photo?: string[] }> }) {
  const { slug, photo = [] } = await params;
  if (slug === "." || slug === ".." || (photo.length &&
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/[1-3]$/.test(photo.join("/"))))
    return new Response(null, { status: 404 });
  const api = process.env.PRICING_API_URL ?? "http://127.0.0.1:5080";
  const path = ["/api/v2/public/stores", encodeURIComponent(slug), "tv", ...photo].join("/");
  try {
    const response = await fetch(new URL(path, api), {
      cache: "no-store", redirect: "error", signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
    });
    return new Response(response.ok ? response.body : null, { status: response.status, headers: {
      "Content-Type": photo.length ? "image/jpeg" : "application/json",
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    } });
  } catch {
    return new Response(null, { status: 503 });
  }
}
