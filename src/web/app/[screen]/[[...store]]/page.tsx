import { notFound } from "next/navigation";
import PriceDisplay from "../../price-display/price-display";

import { publicHub } from "../../../lib/public-hub";

// TV veya vitrin yolunu fiyat ekranına bağlar. Geçersiz ekran ve fazla yol parçası 404 üretir.
export default async function PricePage({
  params,
}: {
  params: Promise<{ screen: string; store?: string[] }>;
}) {
  const { screen, store = [] } = await params;
  if ((screen !== "tv" && screen !== "vitrin") || store.length > 1) {
    notFound();
  }

  // Adres şube içermiyorsa demo açılır. Şube değişince React anahtarı ekranın fiyat belleğini sıfırlar.
  const slug = store[0] ?? "demo";
  return <PriceDisplay key={screen + slug} screen={screen} slug={slug} hubUrl={publicHub()} />;
}
