"use client";

import { useCallback } from "react";
import { usePanelBranch } from "../panel-session";

export type BillingParty = {
  kind: "individual" | "company";
  name?: string; givenName?: string; familyName?: string; taxId?: string; taxOffice?: string;
  street?: string; district?: string; city?: string; country?: string; mailbox?: string;
};
export type ReceiptStyle = { storeName: string; contact?: string; logo?: string; paper: "58mm" | "80mm" | "a4"; fontSize: number };
export type Settings = { receipt: ReceiptStyle; issuer: BillingParty | null };
export type Receipt = {
  kind: string; id: string; sourceId: string; occurredAt: string; partyName: string | null;
  total: string; unit: string; sourceTotal?: string; sourceBalance?: string; refundId?: string;
  custody?: { holder: string; note: string; actor: string; physicalGrams?: string; metalGrams?: string; fineness?: number };
  items: { description: string; reference: string; quantity: string; unit: string; amount: string }[];
  payments: { method: string; unit: string; quantity: string; amountTry: string; rate?: string; rateSource?: string;
    installments?: number; rule?: { bank: string } }[];
};
export type Outgoing = {
  id: string; saleId: string; kind: "invoice" | "archive"; state: string; providerNumber?: string;
  errorCode?: string; refundId?: string; test: true;
  snapshot: { issuer: BillingParty; customer: BillingParty; sale: Receipt; issueDate: string; currency: string };
};
export type OutgoingView = { testEnabled: boolean; saleRefundId?: string; document: Outgoing | null };
export type Incoming = {
  id: string; number: string; purchaseId: string; supplierName: string; amount: string; issueDate: string; test: true;
};
export type IncomingView = { testEnabled: boolean; document: Incoming | null };

export const dateTime = new Intl.DateTimeFormat("tr-TR", {
  dateStyle: "short", timeStyle: "short", timeZone: "Europe/Istanbul",
});
const errors: Record<string, string> = {
  invalid_billing_party: "Taraf bilgilerini kontrol edin. TCKN 11, VKN 10 rakam olmalıdır.",
  invalid_document_settings: "Fiş ayarlarını, logo boyutunu ve düzenleyen tarafın bilgilerini kontrol edin.",
  issuer_required: "Belge Ayarları’ndan düzenleyen tarafın fatura bilgilerini tamamlayın.",
  customer_billing_required: "Cari Hesaplar’da satışın müşteri kartındaki belge bilgilerini tamamlayın.",
  provider_disabled: "Bu ortamda belge sağlayıcısı kapalı.",
  document_exists: "Bu satış için başka türde bir belge kaydedilmiş.",
  sale_refunded: "Satış iade edildi. Yeni belge gönderilemez.",
  refund_required: "Belge iadesi için önce satışın tam iadesini kaydedin ve gönderilmiş belgeyi sorgulayın.",
  invalid_incoming_document: "Belgenin UUID, numara, tarih ve tutarını kontrol edin.",
  incoming_total_mismatch: "Belge tutarı teslim alınan alışın toplamıyla eşleşmiyor.",
  incoming_already_linked: "Belge veya alış için farklı bir bağlantı mevcut.",
  403: "Bu işlem için şube yönetim yetkisi gerekiyor.",
  404: "Bu şubede kayıt bulunamadı.",
};

export function documentError(error: unknown) {
  return errors[error instanceof Error ? error.message : ""] ?? "Belge işlemi tamamlanamadı. Tekrar deneyin.";
}

export function useDocumentRequest() {
  const { branch, expire, refreshSession } = usePanelBranch();
  const base = `/api/panel/branches/${branch.id}/documents`;
  return useCallback(async <T,>(path: string, signal: AbortSignal, body?: object): Promise<T> => {
    const response = await fetch(base + path, {
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    if (response.status === 401) expire();
    if (response.status === 403) refreshSession();
    if (!response.ok) {
      const problem = await response.json().catch(() => null) as { status?: string } | null;
      throw new Error(problem?.status ?? String(response.status));
    }
    return response.json() as Promise<T>;
  }, [base, expire, refreshSession]);
}
