import { useEffect, useState } from "react";

export type PriceStatus = "FRESH" | "WAITING" | "CHECKING" | "STALE" | "UNAVAILABLE";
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

type Market = Partial<PrivateMarket> & { streamVersion?: number; serverTime: string; prices: MarketPrice[] };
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
    if ((price.status !== "FRESH" && price.status !== "STALE" && price.status !== "WAITING" && price.status !== "CHECKING") || typeof price.amount !== "string" ||
      !/^\d+\.\d{2}$/.test(price.amount) || !price.freshUntil || !price.observedAt ||
      !Number.isFinite(Date.parse(price.observedAt)) || !Number.isSafeInteger(price.publicationVersion)) return null;
    const remaining = Date.parse(price.freshUntil) - serverTime;
    if (!Number.isFinite(remaining)) return null;
    prices.push({ ...price, deadline: started + (price.status === "FRESH" ? remaining : 0) });
  }

  const version = payload.streamVersion ?? 0;
  if (!Number.isSafeInteger(version) || version < 0) return null;
  return { prices, serverTime, version, management: privateRead ? payload as PrivateMarket : null };
}

function displayAt(prices: TimedPrice[], now: number): TimedPrice[] {
  return prices.map((price) => {
    if (price.status !== "FRESH" || price.deadline > now) return price;
    if (price.sourceKind !== "MANUAL") return { ...price, status: "CHECKING" };
    // The expired amount must disappear even when the next HTTP read is unavailable.
    return { ...price, amount: null, status: "UNAVAILABLE", observedAt: null, source: null, sourceKind: null,
      freshUntil: null, publicationVersion: null, prerequisite: "Manuel fiyat süresi doldu." };
  });
}

export function useMarketPrices(url: string, revision = 0, onUnauthorized?: () => void,
  hubUrl?: string, slug?: string) {
  const [streamDelayed, setStreamDelayed] = useState(false);
  const [snapshot, setSnapshot] = useState<ReturnType<typeof parseMarket>>(null);
  const [liveStream, setLiveStream] = useState(false);
  const [recoveries, setRecoveries] = useState(0);
  const [checkedAt, setCheckedAt] = useState<number>();
  const [now, setNow] = useState(0);
  const [readStatus, setReadStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    const lifetime = new AbortController();
    let started = 0;
    let completed = 0;
    let newestServerTime = -Infinity;
    let applied = -1;
    let expected = -1;
    let delayTimer: number | undefined;
    setStreamDelayed(false);
    let repairing = false;
    let missed = false;
    let pendingVersion = -1;
    let repairTimer: number | undefined;
    setLiveStream(false);
    setCheckedAt(undefined);

    let clockOffset: number | undefined;
    let live = false;
    let disconnect: (() => void) | undefined;
    let priceExpiry: number | undefined;

    function accept(next: NonNullable<ReturnType<typeof parseMarket>>) {
      if (next.version < applied || (next.version === applied && next.serverTime < newestServerTime)) return;
      if (missed && next.version >= expected) {
        setRecoveries(count => count + 1);
        missed = false;
      }
      applied = next.version;
      if (applied >= expected) {
        window.clearTimeout(delayTimer);
        delayTimer = undefined;
        setStreamDelayed(false);
      }
      newestServerTime = next.serverTime;
      setSnapshot((current) => {
        const previous = new Map(current?.prices.map((p) => [`${p.symbol}:${p.direction}`, p]));
        return { ...next, prices: next.prices.map((price) => {
          const last = previous.get(`${price.symbol}:${price.direction}`);
          return last && last.source === price.source && last.freshUntil === price.freshUntil
            ? { ...price, deadline: Math.min(last.deadline, price.deadline) }
            : price;
        }) };
      });
      // Süre dolması yeni veritabanı yazımı üretmez. Süre dolunca gecikme nedenini ve varsa manuel fiyatın altındaki otomatik fiyatı oku.
      window.clearTimeout(priceExpiry);
      const expires = Math.min(...next.prices.filter(row => row.status === "FRESH").map(row => row.deadline));
      if (Number.isFinite(expires)) {
        priceExpiry = window.setTimeout(refresh, Math.max(250, expires - performance.now() + 100));
      }
      setNow(performance.now());
      setReadStatus("ready");
    }

    // Kontrol iletisi, fiyat mesajını 60 ms'lik birleştirme penceresinde geçebilir.
    function verifyVersion(version: number) {
      if (lifetime.signal.aborted || version <= applied) return;
      expected = Math.max(expected, version);
      if (delayTimer === undefined) {
        delayTimer = window.setTimeout(() => {
          if (!lifetime.signal.aborted && applied >= 0 && applied < expected) setStreamDelayed(true);
        }, 5_000);
      }
      if (repairTimer !== undefined || repairing) return;
      repairTimer = window.setTimeout(async () => {
        repairTimer = undefined;
        if (lifetime.signal.aborted || applied >= expected) return;
        missed = applied >= 0 && pendingVersion < expected;
        repairing = true;
        try { await refresh(); } finally { repairing = false; }
      }, 150);
    }

    function receive(value: unknown) {
      if (!navigator.onLine || lifetime.signal.aborted) return;
      const now = performance.now();
      const server = (value as { serverTime?: string } | null)?.serverTime;
      const timestamp = Date.parse(server ?? "");
      // HTTP isteğiyle eşlenen monoton saat, gecikmiş bir mesajın ömrünü uzatmaz.
      const origin = clockOffset === undefined ? now : Math.min(now, timestamp + clockOffset);
      const next = parseMarket(value, origin, false);
      if (!next) { void refresh(); return; }
      if (next.version < applied || (next.version === applied && next.serverTime < newestServerTime)) return;
      if (onUnauthorized) {
        // Özel seçim ve manuel sürümler yalnız oturumlu uçtan okunur.
        if (next.version > applied) {
          pendingVersion = next.version;
          verifyVersion(next.version);
        }
        return;
      }
      completed = ++started;
      accept(next);
    }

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
        if (next.version < applied || (next.version === applied && next.serverTime < newestServerTime)) return;
        clockOffset = startedAt - next.serverTime;
        completed = sequence;
        accept(next);
      } catch {
        if (lifetime.signal.aborted || sequence < completed) return;
        setReadStatus("error");
      }
    }

    void refresh();
    let poll = window.setInterval(refresh, 5_000);
    if (hubUrl && slug) {
      void import("./market-connection").then(({ connectMarket }) => {
        if (lifetime.signal.aborted) return;
        disconnect = connectMarket(hubUrl, slug, receive, (ready) => {
          if (lifetime.signal.aborted || live === ready) return;
          live = ready;
          setLiveStream(ready);
          window.clearInterval(poll);
          poll = window.setInterval(refresh, ready ? 30_000 : 5_000);
          // Abonelik kurulurken veya bağlantı kopukken kaçırılan sürümleri REST ile al.
          void refresh();
        }, version => {
          setCheckedAt(Date.now());
          verifyVersion(version);
        });
      }).catch(() => { /* Dinamik paket yüklenemediğinde REST zamanlayıcısı sürer. */ });
    }
    window.addEventListener("online", refresh);
    return () => {
      lifetime.abort();
      window.clearTimeout(delayTimer);
      disconnect?.();
      window.clearTimeout(repairTimer);
      window.clearTimeout(priceExpiry);
      window.clearInterval(poll);
      window.removeEventListener("online", refresh);
    };
  }, [url, revision, onUnauthorized, hubUrl, slug]);

  useEffect(() => {
    if (!snapshot) return;
    const deadline = Math.min(...snapshot.prices.map((p) => p.deadline).filter((deadline) => deadline > now));
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(() => {
      setNow(performance.now());
    }, Math.max(1, Math.ceil(deadline - performance.now())));
    return () => window.clearTimeout(timer);
  }, [snapshot, now]);

  return { prices: displayAt(snapshot?.prices ?? [], now), management: snapshot?.management ?? null, readStatus,
    streamDelayed, liveStream, recoveries, checkedAt, streamVersion: snapshot?.version, serverTime: snapshot?.serverTime };
}

export function groupPrices(prices: MarketPrice[]) {
  const groups = new Map<string, { symbol: string; name: string; unit: string; buy?: MarketPrice; sell?: MarketPrice }>();
  for (const price of prices) {
    const row = groups.get(price.symbol) ?? { symbol: price.symbol, name: price.name, unit: price.unit };
    groups.set(price.symbol, price.direction === "BUY" ? { ...row, buy: price } : { ...row, sell: price });
  }
  return [...groups.values()];
}
