import { useEffect, useState } from "react";

// Ekran açılış sorgusundan sonra kamu fiyat adresini beş saniyede bir okur.
const POLL_INTERVAL_MS = 5_000;

// Ekranın geçerli yayını. deadline tarayıcının monoton saatindedir ve yalnız bu ekran oturumunda kullanılır.
type Publication = {
  amount: string;
  version: number;
  observedAt: string;
  deadline: number;
  status: "FRESH" | "STALE";
};

type ReadStatus = "loading" | "ready" | "error";

// Şubenin son geçerli yayını ve en son tamamlanan isteğin durumu.
export function usePublicPrice(slug: string, revision = 0) {
  const [publication, setPublication] = useState<Publication | null>(null);
  const [readStatus, setReadStatus] = useState<ReadStatus>("loading");

  useEffect(() => {
    const lifetime = new AbortController();
    const url = `/api/v1/public/stores/${encodeURIComponent(slug)}/prices`;
    let started = 0;
    let completed = 0;

    function finish(sequence: number, status: ReadStatus) {
      if (sequence < completed || lifetime.signal.aborted) return;
      completed = sequence;
      setReadStatus(status);
    }

    // Bir sorgunun başlangıç anı güncellik hesabında kullanılır. Ağ ve JSON hatalarında mevcut yayın korunur.
    async function refresh() {
      const sequence = ++started;
      const startedAt = performance.now();
      try {
        const response = await fetch(url, {
          cache: "no-store",
          signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)]),
        });
        if (!response.ok) {
          finish(sequence, "error");
          return;
        }

        const next = readPublication(await response.json(), startedAt);
        finish(sequence, next === null ? "error" : "ready");
        if (next && !lifetime.signal.aborted) {
          setPublication((current) => acceptPublication(current, next));
        }
      } catch {
        // Son geçerli yayın kendi güncellik süresiyle korunur.
        finish(sequence, "error");
      }
    }

    // İlk sorguyu hemen yap. Ağ geri gelince bir sonraki periyodu beklemeden yeniden oku.
    void refresh();
    const poll = window.setInterval(refresh, POLL_INTERVAL_MS);
    window.addEventListener("online", refresh);
    return () => {
      // Ekran kapanınca veya şube değişince bekleyen istekleri ve olay dinleyicilerini temizle.
      lifetime.abort();
      window.clearInterval(poll);
      window.removeEventListener("online", refresh);
    };
  }, [slug, revision]);

  useEffect(() => {
    // Bir ağ yanıtı gelmese de süre dolduğunda yalnız süreölçeri kuran yayını STALE yap.
    if (!publication || publication.status === "STALE") return;

    const timer = window.setTimeout(() => {
      setPublication((current) =>
        current === publication ? { ...current, status: "STALE" } : current,
      );
    }, Math.ceil(publication.deadline - performance.now()));
    return () => window.clearTimeout(timer);
  }, [publication]);

  return { publication, readStatus };
}

// undefined geçerli boş yayını, null sözleşmeye uymayan yanıtı belirtir.
function readPublication(payload: unknown, startedAt: number): Publication | null | undefined {
  if (typeof payload !== "object" || payload === null || !("prices" in payload)
    || !("serverTime" in payload) || typeof payload.serverTime !== "string"
    || !Array.isArray(payload.prices)) return null;

  const price = payload.prices.find((item) =>
    item?.symbol === "XAU_FINE_GRAM" && item.unit === "TRY_PER_FINE_GRAM" && item.direction === "SELL",
  );
  if (price?.status === "UNAVAILABLE" && price.amount === null && price.publicationVersion === null
    && price.observedAt === null) return undefined;
  if (!price || (price.status !== "FRESH" && price.status !== "STALE")
    || typeof price.amount !== "string" || !/^\d+\.\d{2}$/.test(price.amount)
    || !Number.isSafeInteger(price.publicationVersion) || price.publicationVersion <= 0
    || typeof price.observedAt !== "string" || !Number.isFinite(Date.parse(price.observedAt))
    || typeof price.freshUntil !== "string") return null;

  // Anchor the server's remaining lifetime to request start so transport delay
  // cannot make an expired response appear fresh.
  const remaining = Date.parse(price.freshUntil) - Date.parse(payload.serverTime);
  if (!Number.isFinite(remaining)) return null;

  // Güncellik sınırını istek başlangıcındaki monoton saate bağla. Ağ süresi kalan ömrü uzatamaz.
  const deadline = price.status === "STALE" ? startedAt : startedAt + remaining;
  return {
    amount: price.amount,
    version: price.publicationVersion,
    observedAt: price.observedAt,
    deadline,
    status: deadline > performance.now() ? "FRESH" : "STALE",
  };
}

// Gecikmiş düşük sürümleri reddeder. Daha yeni ve farklı kaynak zamanlı yayın kendi süresiyle kabul edilir.
function acceptPublication(current: Publication | null, next: Publication): Publication {
  if (!current) return next;
  if (next.version < current.version) return current;
  const newVersion = next.version > current.version;
  if (newVersion && next.observedAt !== current.observedAt) return next;

  // Aynı kurla yapılan makas değişiminde tutar güncellenebilir. Eski kaynak zamanı yeniden tazelenmez.
  const deadline = Math.min(current.deadline, next.deadline);
  const status = next.status === "STALE" ? "STALE" : current.status;
  if (!newVersion && deadline === current.deadline && status === current.status) return current;
  return { ...(newVersion ? next : current), deadline, status };
}
