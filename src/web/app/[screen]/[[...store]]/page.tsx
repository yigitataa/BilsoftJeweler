import { notFound } from "next/navigation";
import PriceDisplay from "../../price-display/price-display";

export default async function PricePage({
  params,
}: {
  params: Promise<{ screen: string; store?: string[] }>;
}) {
  const { screen, store = [] } = await params;
  if ((screen !== "tv" && screen !== "vitrin") || store.length > 1) {
    notFound();
  }

  const slug = store[0] ?? "demo";
  return <PriceDisplay key={slug} screen={screen} slug={slug} />;
}
