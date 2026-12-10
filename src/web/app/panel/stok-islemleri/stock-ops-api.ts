"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePanelBranch } from "../panel-session";

export type Access = { canCount: boolean; canManageStock: boolean; canImport: boolean };
export type CountHeader = {
  id: string; startedAt: string; startedBy: string; finishedAt: string | null; finishedBy: string | null;
  appliedAt: string | null; appliedBy: string | null; reason: string | null;
};
export type CountRow = { barcode: string; name: string; expected: boolean; scanned: boolean; state: string; version: string;
  conflict: boolean; decision: string | null; reviewReason: string | null; reviewedBy: string | null; reviewedAt: string | null };
export type CountView = { header: CountHeader; rows: CountRow[]; issues: { barcode: string; reason: string }[] };
export type Branch = { id: string; slug: string };
export type TransferHeader = { id: string; source: Branch; target: Branch; status: "draft" | "sent" | "received";
  createdAt: string; createdBy: string; sentAt: string | null; sentBy: string | null; receivedAt: string | null; receivedBy: string | null };
export type TransferView = { header: TransferHeader; pieces: { barcode: string; sku: string; name: string;
  physicalGrams: string; metalGrams: string; fineness: number }[] };
export type FileKind = "products" | "pieces" | "cash" | "accounts";
export type OpeningFiles = Partial<Record<FileKind, string>>;
export type OpeningPreview = {
  branch: string; businessDate: string; token: string; packageId: string | null;
  columns: { kind: FileKind; fields: { field: string; column: number }[] }[];
  rows: { kind: FileKind | "package"; line: number; sourceKey: string; status: string; problem: string | null; values: string[] }[];
  totals: { products: number; pieces: number; physicalGrams: string; metalGrams: string; fineGrams: string; cashTry: string;
    customerTry: string; supplierTry: string; customerFineGrams: string; supplierFineGrams: string };
};

export const time = new Intl.DateTimeFormat("tr-TR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Istanbul" });
export const stamp = (value: string) => time.format(new Date(value));
export const field = (data: FormData, key: string) => String(data.get(key) ?? "").trim();
export const countStatus = (entry: CountHeader) => entry.appliedAt ? "Fark uygulandı" : entry.finishedAt ? "Onay bekliyor" : "Sayım açık";
export const transferStatus = { draft: "Taslak", sent: "Gönderildi · Yolda", received: "Teslim alındı" };
export const pieceState: Record<string, string> = {
  stock: "Satılabilir", missing: "Sayımda eksik", sold: "Satıldı", supplier_returned: "Tedarikçiye iade edildi",
  transferred: "Başka şubeye transfer edildi", in_transit: "Transferde",
};
export const messages: Record<string, string> = {
  duplicate_barcode: "Bu barkod zaten okutuldu. Sayılan adet aynı kaldı.",
  invalid_barcode: "Barkod biçimi geçersiz.",
  unknown_barcode: "Barkod seçili şubede bulunamadı.",
  other_branch: "Barkod işletmenin başka bir şubesine ait.",
  count_already_open: "Bu şubede tamamlanmayı bekleyen bir sayım var.",
  invalid_transition: "Bu işlem kaydın mevcut durumunda yapılamaz.",
  invalid_input: "Girdi biçimini ve zorunlu alanları kontrol edin.",
  invalid_decision: "Bu karar parçanın görünen durumuna uymuyor.",
  count_review_required: "Stok farkını uygulamadan önce çakışan parçaları inceleyin.",
  count_changed: "Parçanın durumu değişti. Güncel satırı inceleyip yeniden onaylayın.",
  request_conflict: "Bu istek kimliği önceki bir işlemde kullanılmış.",
  forbidden: "Bu işlem için gerekli şube yetkiniz yok.",
  not_found: "Kayıt seçili şubede bulunamadı.",
  wrong_transfer_branch: "Gönderim kaynak, teslim alma hedef şubede yapılır.",
  different_business: "Transfer için aynı işletmeye bağlı iki yetkili şube seçin.",
  piece_not_found: "Barkod kaynak şubede bulunamadı.",
  piece_unavailable: "Parçalardan biri satılabilir durumda değil. Kaynak stok kaydını yenileyin.",
  barcode_conflict: "Barkod hedef şubede kullanılıyor. Hedef stok kaydını inceleyip çakışma çözüldüğünde tekrar deneyin.",
  product_conflict: "Hedefte aynı SKU farklı milyemle kayıtlı. Ürün kartlarını doğrulayıp eşleşmeyi düzeltin.",
  invalid_package: "Pakette hatalı veya mükerrer satırlar var. Dosyaları düzeltip yeniden önizleyin.",
  preview_changed: "Aktarımı etkileyen kayıtlar değişti. Güncel önizlemeyi inceleyip yeniden onaylayın.",
  invalid_header: "Sütun adları şablonla eşleşmiyor.",
  invalid_columns: "Satırdaki sütun sayısı başlıkla eşleşmiyor.",
  invalid_csv: "CSV ayıracı veya tırnak biçimi geçersiz.",
  invalid_value: "Zorunlu alan, tutar, tartım veya kod biçimini kontrol edin.",
  too_many_rows: "Bir pakette en fazla 200 veri satırı kullanılabilir.",
  empty_package: "En az bir veri satırı yükleyin.",
  duplicate_row: "Aynı kaynak anahtarı pakette birden fazla satırda kullanılmış.",
  product_differs: "Bu SKU farklı ürün bilgileriyle kayıtlı.",
  unknown_sku: "SKU hedefte veya ürün kartı dosyasında bulunamadı.",
  source_piece_differs: "Bu kaynak kodu farklı ürün veya tartımla daha önce aktarıldı.",
  cash_opening_exists: "Kasa açılışı mevcut tutarla veya iş günüyle çakışıyor.",
  ambiguous_account: "Aynı türde ve adda birden fazla cari kart var.",
  account_opening_exists: "Bu cari ve birim için farklı bir açılış kaydı var.",
};

export class StockError extends Error {
  constructor(public code: string, public detail?: unknown) { super(messages[code] ?? "İşlem tamamlanamadı. Bağlantıyı ve kaynak kaydı kontrol edin."); }
}
export const problem = (error: unknown) => error instanceof StockError ? error.message : "İşlem tamamlanamadı.";

export function useStockRequest() {
  const { branch, expire } = usePanelBranch();
  return useCallback(async <T,>(path: string, signal: AbortSignal, data?: object): Promise<T> => {
    const response = await fetch(`/api/panel/branches/${branch.id}/stock-operations${path}`, {
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      ...(data !== undefined && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
    });
    if (response.status === 401) expire();
    if (!response.ok) {
      const result = await response.json().catch(() => null);
      throw new StockError(result?.status ?? (response.status === 403 ? "forbidden" : "not_found"), result?.value);
    }
    return response.json() as Promise<T>;
  }, [branch.id, expire]);
}

export function useStockOperation() {
  const request = useStockRequest();
  const controller = useRef<AbortController | null>(null);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean; warning?: boolean }>();
  useEffect(() => {
    const lifetime = new AbortController();
    controller.current = lifetime;
    return () => lifetime.abort();
  }, []);
  async function run(operation: (signal: AbortSignal) => Promise<void>, onError?: (error: unknown) => void) {
    const signal = controller.current?.signal;
    if (!signal || active.current) return;
    active.current = true;
    setBusy(true);
    setNotice(undefined);
    try { await operation(signal); }
    catch (error) {
      if (!signal.aborted) { onError?.(error); setNotice({ text: problem(error), error: true }); }
    } finally {
      active.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  return { request, run, busy, notice, setNotice };
}
