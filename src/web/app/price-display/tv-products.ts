import { useEffect, useState } from "react";

type TvProduct = { revision: string; name: string; priceTry: number; frames: number };

export function useTvProducts(slug: string) {
  const url = `/api/v2/public/stores/${encodeURIComponent(slug)}/tv`;
  const [products, setProducts] = useState<TvProduct[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const response = await fetch(url, { cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
        if (!response.ok) throw new Error();
        const next: TvProduct[] = await response.json();
        if (!controller.signal.aborted) setProducts(next);
      } catch {
        // Bağlantı koptuğunda eski stok veya satış fiyatıyla reklam yapma.
        if (!controller.signal.aborted) setProducts([]);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [url]);

  const [step, setStep] = useState(0);
  const length = 5 + products.reduce((sum, p) => sum + p.frames, 0);
  useEffect(() => {
    setStep(0);
    if (length === 5) return;
    const timer = window.setInterval(() => setStep(value => (value + 1) % length), 3000);
    return () => window.clearInterval(timer);
  }, [length]);

  let index = step - 5;
  for (const product of products) {
    if (index < 0) break;
    if (index < product.frames) return { ...product, angle: index + 1, src: `${url}/${product.revision}/${index + 1}` };
    index -= product.frames;
  }
}
