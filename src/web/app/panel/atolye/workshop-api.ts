"use client";

import { useCallback } from "react";
import { usePanelBranch } from "../panel-session";

export type JobKind = "custody" | "repair" | "order";
export type JobAction = "accepted" | "sent" | "ready" | "collected" | "delivered" | "cancelled" | "returned";
export type Event = { id: string; action: JobAction; holder: string | null; note: string; actor: string; occurredAt: string };
export type Payment = { id: string; kind: string; amount: string; sourceId: string | null; cashDayId: string };
export type Job = {
  id: string; kind: JobKind; customerId: string; customerName: string; description: string; quantity: number;
  physicalGrams: string | null; metalGrams: string | null; fineness: number | null; targetDate: string | null;
  amount: string; collected: string; remaining: string; status: JobAction; holder: string | null;
  history: Event[]; payments: Payment[];
};
export type Piece = { barcode: string; name: string; physicalGrams: string; metalGrams: string; fineness: number; fineGrams: string };
export type Conversion = {
  id: string; lotId: string; destination: "workshop" | "melting"; status: "sent" | "returned";
  sentMetalGrams: string; sentFineGrams: string; remainingFineGrams: string; pendingFineGrams: string; dispatch: Event;
  return: { event: Event; labor: string; returnedFineGrams: string; lossFineGrams: string; lossReason: string | null; pieces: Piece[] } | null;
};
export type Permissions = { canManage: boolean; canCollect: boolean; canCancel: boolean; canConvert: boolean };
export type Workshop = { permissions: Permissions; jobs: Job[]; conversions: Conversion[] };
export type Customer = { id: string; kind: string; name: string };
export type Product = { id: string; name: string; sku: string; fineness: number };
export type Lot = {
  receipt: { id: string; customerName: string; fineness: number }; status: string; remainingFineGrams: string;
};
export type Write = (event: React.FormEvent<HTMLFormElement>, path: string, payload: object) => void;

export const kindNames = { custody: "Emanet", repair: "Tamir", order: "Özel sipariş" };
export const states: Record<JobAction, string> = {
  accepted: "Kabul edildi", sent: "Atölyeye gönderildi", ready: "Teslim için hazır",
  collected: "Tamir bedeli tahsil edildi", delivered: "Müşteriye teslim edildi", cancelled: "İptal edildi", returned: "Stoka alındı",
};
export const paymentNames: Record<string, string> = {
  repair_fee: "Tamir tahsilatı", deposit: "Kapora tahsilatı", order_balance: "Kalan tutar tahsilatı", deposit_refund: "Kapora iadesi",
};
const errors: Record<string, string> = {
  invalid_request: "Girdileri kontrol edin. Ağırlıkları ve tutarları belirtilen ondalık hassasiyetle girin.",
  invalid_transition: "Bu işlem kaydın mevcut durumunda yapılamaz.",
  request_conflict: "İstek anahtarı başka bir işlemde kullanılmış.",
  cash_amount_changed: "Onaylanan tutar değişti. Güncel kaydı kontrol edip yeniden onaylayın.",
  cash_not_open: "Bugünün TL kasasını açın.", cash_closed: "Bugünün TL kasası kapalı.",
  previous_day_open: "Önceki kasa gününü kapatın.", insufficient_cash: "İade için TL kasasında yeterli nakit yok.",
  insufficient_gold: "Gönderilen miktar partide elde bulunan has gramı aşıyor.",
  gold_not_reconciled: "Dönen parçaların has gramı ile fire toplamı gönderilen has grama eşit olmalı.",
  conversion_exists: "Bu parti için atölye veya eritme dönüşümü zaten açılmış.",
  conversion_returned: "Bu dönüşümün parça teslimi zaten tamamlanmış.",
  "403": "Bu şubede bu işlem için yetkiniz yok.", "404": "Kayıt bu şubede bulunamadı.",
};
export const workError = (error: unknown) => errors[error instanceof Error ? error.message : ""] ??
  "İşlem kaydedilemedi veya bağlantı kesildi. Kaydı kontrol edip tekrar deneyin.";

export function useWorkshopRequest() {
  const { branch, expire } = usePanelBranch();
  return useCallback(async <T,>(path: string, signal: AbortSignal, data?: object): Promise<T> => {
    const response = await fetch(`/api/panel/branches/${branch.id}${path}`, {
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      ...(data && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
    });
    if (response.status === 401) expire();
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      throw new Error(failure?.status ?? String(response.status));
    }
    return response.json() as Promise<T>;
  }, [branch.id, expire]);
}

export const formText = (values: FormData, field: string) => String(values.get(field) ?? "").trim();
export const formDecimal = (values: FormData, field: string) => formText(values, field).replace(",", ".");
