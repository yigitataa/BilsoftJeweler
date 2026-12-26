"use client";

import type { PriceStatus } from "../../price-display/use-market-prices";
import { useCallback } from "react";
import { usePanelBranch } from "../panel-session";

export type PosRule = {
  id: string; bank: string; minInstallments: number; maxInstallments: number; revision: number; percent: string;
};
export type PaymentSettings = { canManagePos: boolean; rules: PosRule[] };
export type DirectionalRate = {
  symbol: string; direction: "BUY" | "SELL"; status: PriceStatus;
  amount: string | null; source: string | null; observedAt: string | null; freshUntil: string | null;
};
export type PaymentLine = {
  id?: string; method: "cash" | "fx" | "card"; unit: string; quantity: string; amountTry: string;
  rate?: string; observedAt?: string; rateSource?: string; rule?: PosRule; installments?: number;
  commission?: string; posResult?: "approved"; movementId?: string;
};

export const paymentErrors: Record<string, string> = {
  forbidden: "Bu işlem için yetkiniz yok.",
  "403": "Bu işlem için yetkiniz yok.",
  "404": "Kayıt bu şubede bulunamadı.",
  invalid_payment: "Tutarı, birimi ve seçilen ödeme bilgilerini kontrol edin.",
  invalid_rule: "Banka/POS adını, taksit aralığını ve komisyon yüzdesini kontrol edin.",
  overlapping_rule: "Bu banka/POS için taksit aralığı mevcut bir kuralla çakışıyor.",
  rule_changed: "Komisyon kuralı değişti. Listeyi yenileyip tekrar deneyin.",
  payment_conflict: "İşlem anahtarı farklı ödeme bilgileriyle kullanılmış.",
  rate_unavailable: "Seçilen yön için şubenin geçerli kuru bulunamadı.",
  rate_stale: "Kurun işlem süresi doldu. Güncel kur geldikten sonra tekrar deneyin.",
  rate_changed: "Kur değişti. Yeni kuru ve TL karşılığını kontrol edip yeniden onaylayın.",
  insufficient_currency: "Bu döviz biriminde yeterli kasa bakiyesi yok.",
  insufficient_cash: "Fiziksel TL kasasında yeterli nakit yok.",
  insufficient_gold: "Seçilen altın partisinde yeterli has gram yok.",
  cash_not_open: "Bugünün kasasını açın.",
  cash_closed: "Bugünün kasası kapalı.",
  previous_day_open: "Önceki iş gününün kasası açık.",
  amount_exceeds_due: "Tutar kaynak borcun açık has gram bakiyesini aşıyor.",
  overpayment: "Ödemeler sepet toplamını aşıyor.",
  credit_approval_required: "Açık tutar için müşteri seçin ve veresiye onayını işaretleyin.",
  pos_rule_missing: "Seçilen banka/POS ve taksit sayısı için komisyon kuralı yok.",
  pos_approval_required: "Kart ödemesinin onaylandığını kaydedin.",
  pos_refund_required: "Kart iadesinin onaylandığını kaydedin.",
  payment_quote_changed: "Kur veya komisyon kuralı değişti. Ödemeleri yeniden hesaplayın.",
};

export const paymentDate = new Intl.DateTimeFormat("tr-TR", {
  dateStyle: "short", timeStyle: "medium", timeZone: "Europe/Istanbul",
});

export function usePaymentApi() {
  const { branch, expire, refreshSession } = usePanelBranch();
  return useCallback(async function request<T>(path: string, signal: AbortSignal, body?: object): Promise<T> {
    const response = await fetch(`/api/panel/branches/${branch.id}${path}`, {
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    if (response.status === 401) expire();
    if (response.status === 403) refreshSession();
    if (!response.ok) {
      const problem = await response.json().catch(() => null) as { status?: string } | null;
      throw new Error(problem?.status || String(response.status));
    }
    return response.json() as Promise<T>;
  }, [branch.id, expire, refreshSession]);
}

export function paymentError(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  return Object.hasOwn(paymentErrors, code) ? paymentErrors[code] : "İşlem sonucu alınamadı. Aynı bilgilerle tekrar deneyin.";
}

export function decimalInput(value: FormDataEntryValue | null) {
  return String(value ?? "").trim().replace(",", ".");
}
