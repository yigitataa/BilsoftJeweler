export const reports = {
  satis: { title: "Satış ve İade", api: "sales" },
  alim: { title: "Tedarikçi Alımı", api: "purchases" },
  stok: { title: "Stok ve Hareket", api: "stock" },
  kasa: { title: "Kasa ve Ödeme", api: "cash" },
  cari: { title: "Cari Ekstre", api: "accounts" },
} as const;

export type ReportKey = keyof typeof reports;
export type Period = "daily" | "monthly" | "yearly" | "custom";
export type Party = "customer" | "supplier";
export type ReportFilters = { kind: ReportKey; period: Period; from?: string; to?: string; party?: Party };

export function reportLink(branch: string, { kind, period, from, to, party }: ReportFilters) {
  const query = new URLSearchParams({ sube: branch, rapor: kind, donem: period });
  if (from) query.set("baslangic", from);
  if (to) query.set("bitis", to);
  if (party) query.set("cari", party);
  return `/panel/raporlar?${query}`;
}

export const dailyReport = (branch: string, kind: ReportKey, from: string, party?: Party) =>
  reportLink(branch, { kind, period: "daily", from, party });
