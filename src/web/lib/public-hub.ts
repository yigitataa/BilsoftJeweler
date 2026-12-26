// İç API adresini dışarı taşıma. Gerçek dağıtımda /hubs/prices aynı kökenden WebSocket'e yönlendirilir.
export function publicHub() {
  const configured = process.env.PRICE_HUB_URL;
  if (configured === "off") return undefined;
  if (configured) return configured;
  const api = URL.parse(process.env.PRICING_API_URL ?? "http://127.0.0.1:5080");
  return api && ["127.0.0.1", "localhost", "[::1]"].includes(api.hostname)
    ? api.origin + "/hubs/prices" : "/hubs/prices";
}

