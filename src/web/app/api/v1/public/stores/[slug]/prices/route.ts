import { publicPriceProxy } from "../../../../../../../lib/public-price-proxy";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  return publicPriceProxy(request, (await params).slug, "v1");
}
