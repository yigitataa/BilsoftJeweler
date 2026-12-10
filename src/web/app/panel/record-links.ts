import { stockBarcode } from "./stok/code128";

export type PanelQuery = Record<string, string | string[] | undefined>;
export const recordId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function branchValue(query: PanelQuery, branch: string, key: string, pattern: RegExp) {
  const value = query[key];
  return query.sube === branch && typeof value === "string" && pattern.test(value) ? value : undefined;
}

function recordLink(path: string, branch: string, values: Record<string, string>) {
  return `/panel/${path}?${new URLSearchParams({ sube: branch, ...values })}`;
}

export const stockLink = (branch: string, barcode: string) => recordLink("stok", branch, { barkod: barcode });
export const saleLink = (branch: string, sale: string) => recordLink("satis", branch, { satis: sale });
export const cashLink = (branch: string, day: string, movement?: string) =>
  recordLink("kasa", branch, movement ? { gun: day, hareket: movement } : { gun: day });
export const accountLink = (branch: string, party: string, entry?: string) =>
  recordLink("cari", branch, entry ? { cari: party, hareket: entry } : { cari: party });
export const goldLink = (branch: string, movement: string) => recordLink("altin", branch, { hareket: movement });
export const countLink = (branch: string, id: string) => recordLink("stok-islemleri", branch, { gorunum: "sayim", kayit: id });
export const transferLink = (branch: string, source: string, id: string) =>
  recordLink("stok-islemleri", branch, { gorunum: "transfer", kaynak: source, kayit: id });
export const workshopLink = (branch: string, id: string) => recordLink("atolye", branch, { kayit: id });
export const currencyLink = (branch: string, movement: string) => recordLink("odemeler", branch, { hareket: movement });
export const purchaseLink = (branch: string, supplier: string, purchase: string) =>
  recordLink("cari", branch, { tedarikci: supplier, alim: purchase });
export const newProductLink = (branch: string) => recordLink("stok", branch, { islem: "kart" });

export const linkedBarcode = (query: PanelQuery, branch: string) => branchValue(query, branch, "barkod", stockBarcode);
