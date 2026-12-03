// Vekil uçtan dönen tüm durumlarda önbelleğe alma kapalıdır.
const headers = { "Cache-Control": "no-store" };

// Aynı origin üzerinden gelen tarayıcı sorgusunu ASP.NET Core API'sine iletir.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  // Nokta parçaları URL oluşturulurken yol normalleştirmesine girebildiği için 404 ile sonlandırılır.
  if (slug === "." || slug === "..") {
    return new Response(null, { status: 404, headers });
  }

  try {
    // API adresi web sunucusunun ortamından gelir. Slug tek bir URL yol parçası olarak kodlanır.
    const api = process.env.PRICING_API_URL ?? "http://127.0.0.1:5080";
    const url = new URL(`/api/v1/public/stores/${encodeURIComponent(slug)}/prices`, api);
    // İstemcinin iptali veya sekiz saniyelik sınır isteği durdurur. API yönlendirmeleri izlenmez.
    const response = await fetch(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8_000)]),
    });
    const contentType = response.headers.get("content-type");
    // API hata durumunu koru. Başarılı yanıtta gövdeyi ve içerik türünü geçir.
    if (!response.ok) {
      return new Response(null, { status: response.status, headers });
    }

    return new Response(await response.text(), {
      status: response.status,
      headers: { ...headers, "Content-Type": contentType ?? "application/json" },
    });
  // Bağlantı, yönlendirme ve zaman aşımı gibi aktarım hatalarında 503 döner.
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
