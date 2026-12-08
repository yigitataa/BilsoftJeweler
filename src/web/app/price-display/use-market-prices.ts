import { useEffect, useState } from "react";

export type PriceStatus = "FRESH" | "STALE" | "UNAVAILABLE";
export type Direction = "BUY" | "SELL";

export type MarketPrice = {
  symbol: string;
  name: string;
  unit: string;
  direction: Direction;
  status: PriceStatus;
  amount: string | null;
  source: string | null;
  sourceKind: "PROVIDER" | "RULE" | "MANUAL" | null;
  observedAt: string | null;
  freshUntil: string | null;
  publicationVersion: number | null;
  prerequisite: string | null;
};

export type PrivateMarket = {
  selectionVersion: number;
  publishedSymbols: string[];
  manualVersions: { symbol: string; direction: Direction; version: number }[];
};

export const unitNames: Record<string, string> = {
  TRY_PER_FINE_GRAM: "TL / has g",
  TRY_PER_PIECE: "TL / adet",
  TRY_PER_GRAM: "TL / g",
  TRY_PER_USD: "TL / USD",
  TRY_PER_EUR: "TL / EUR",
};

export const sourceNames: Record<string, string> = {
  GOLDAPI: "GoldAPI",
  BRANCH_GOLD_SELL_RULE: "Şube satış kuralı",
  ZIYNET_RULE: "Onaylı ziynet kuralı",
  BRANCH_MANUAL: "Manuel",
};

type Market = Partial<PrivateMarket> & { serverTime: string; prices: MarketPrice[] };
type TimedPrice = MarketPrice & { deadline: number };

function parseMarket(value: unknown, started: number, privateRead: boolean) {
  if (typeof value !== "object" || value === null) return null;
  const payload = value as Market;
  const serverTime = Date.parse(payload.serverTime);
  if (!Number.isFinite(serverTime) || !Array.isArray(payload.prices) ||
    (privateRead && (!Number.isSafeInteger(payload.selectionVersion) ||
      !Array.isArray(payload.publishedSymbols) || !Array.isArray(payload.manualVersions)))) return null;
  const prices: TimedPrice[] = [];
  for (const price of payload.prices) {
    if (!price || typeof price.symbol !== "string" || typeof price.name !== "string" ||
      !Object.hasOwn(unitNames, price.unit) || (price.direction !== "BUY" && price.direction !== "SELL")) return null;
    if (price.status === "UNAVAILABLE" && price.amount === null && price.freshUntil === null) {
      prices.push({ ...price, deadline: Infinity });
      continue;
    }
    if ((price.status !== "FRESH" && price.status !== "STALE") || typeof price.amount !== "string" ||
      !/^\d+\.\d{2}$/.test(price.amount) || !price.freshUntil || !price.observedAt ||
      !Number.isFinite(Date.parse(price.observedAt)) || !Number.isSafeInteger(price.publicationVersion)) return null;
    const remaining = Date.parse(price.freshUntil) - serverTime;
    if (!Number.isFinite(remaining)) return null;
    prices.push({ ...price, deadline: started + (price.status === "STALE" ? 0 : remaining) });
  }

  return { prices, serverTime, management: privateRead ? payload as PrivateMarket : null };
}

function displayAt(prices: TimedPrice[], now: number): TimedPrice[] {
  return prices.map((price) => {
    if (price.status !== "FRESH" || price.deadline > now) return price;
    if (price.sourceKind !== "MANUAL") return { ...price, status: "STALE" };
    // The expired amount must disappear even when the next HTTP read is unavailable.
    return { ...price, amount: null, status: "UNAVAILABLE", observedAt: null, source: null, sourceKind: null,
      freshUntil: null, publicationVersion: null, prerequisite: "Manuel fiyat süresi doldu." };
  });
}

export function useMarketPrices(url: string, revision = 0, onUnauthorized?: () => void) {
  const [snapshot, setSnapshot] = useState<ReturnType<typeof parseMarket>>(null);
  const [now, setNow] = useState(0);
  const [readStatus, setReadStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    const lifetime = new AbortController();
    let started = 0;
    let completed = 0;
    let newestServerTime = -Infinity;

    async function refresh() {
      const sequence = ++started;
      const startedAt = performance.now();
      try {
        const response = await fetch(url, {
          cache: "no-store",
          signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]),
        });
        if (lifetime.signal.aborted || sequence < completed) return;
        if (response.status === 401 && onUnauthorized) {
          onUnauthorized();
          return;
        }
        if (!response.ok) throw new Error("Market prices");
        const next = parseMarket(await response.json(), startedAt, Boolean(onUnauthorized));
        if (lifetime.signal.aborted || sequence < completed) return;
        if (!next) throw new Error("Market payload");
        if (next.serverTime < newestServerTime) return;
        newestServerTime = next.serverTime;
        completed = sequence;
        setSnapshot((current) => {
          const previous = new Map(current?.prices.map((p) => [`${p.symbol}:${p.direction}`, p]));
          return { ...next, prices: next.prices.map((price) => {
            const last = previous.get(`${price.symbol}:${price.direction}`);
            return last && last.source === price.source && last.freshUntil === price.freshUntil
              ? { ...price, deadline: Math.min(last.deadline, price.deadline) }
              : price;
          }) };
        });
        setNow(performance.now());
        setReadStatus("ready");
      } catch {
        if (lifetime.signal.aborted || sequence < completed) return;
        setReadStatus("error");
      }
    }

    void refresh();
    const poll = window.setInterval(refresh, 5_000);
    window.addEventListener("online", refresh);
    return () => {
      lifetime.abort();
      window.clearInterval(poll);
      window.removeEventListener("online", refresh);
    };
  }, [url, revision, onUnauthorized]);

  useEffect(() => {
    if (!snapshot) return;
    const deadline = Math.min(...snapshot.prices.map((p) => p.deadline).filter((deadline) => deadline > now));
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(() => {
      setNow(performance.now());
    }, Math.max(1, Math.ceil(deadline - performance.now())));
    return () => window.clearTimeout(timer);
  }, [snapshot, now]);

  return { prices: displayAt(snapshot?.prices ?? [], now), management: snapshot?.management ?? null, readStatus };
}

export function groupPrices(prices: MarketPrice[]) {
  const groups = new Map<string, { symbol: string; name: string; unit: string; buy?: MarketPrice; sell?: MarketPrice }>();
  for (const price of prices) {
    const row = groups.get(price.symbol) ?? { symbol: price.symbol, name: price.name, unit: price.unit };
    groups.set(price.symbol, price.direction === "BUY" ? { ...row, buy: price } : { ...row, sell: price });
  }
  return [...groups.values()];
}
