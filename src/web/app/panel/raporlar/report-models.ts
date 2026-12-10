import type { Period } from "./report-links";

export type Total = { count: number; amount: string; lineCount: number };
export type Activity = {
  kind: "purchase" | "sale" | "refund" | "supplier_return"; id: string; recordId: string; supplierId: string | null;
  barcode: string; label: string; amount: string; dayId: string | null; movementId: string | null; occurredAt: string;
  lineCount: number; isExchange: boolean;
};
export type CashDay = {
  id: string; businessDate: string; isOpen: boolean; expectedCash: string; cardTotal: string;
  openingAmount: string; countedCash: string | null; difference: string | null; reopenCount: number;
};
export type Reopening = {
  sequence: number; closedAt: string; closedBy: string; countedCash: string; expectedCash: string; cardTotal: string;
  reopenedAt: string; reopenedBy: string; difference: string;
};
export type Sales = { sales: Total; refunds: Total; netSales: string; rows: Activity[] };
export type Purchases = { purchases: Total; returns: Total; netPurchases: string; rows: Activity[] };
export type Piece = { barcode: string; label: string; physicalGrams: string; fineGrams: string };
export type Stock = {
  current: { count: number; physicalGrams: string; fineGrams: string }; available: Piece[];
  movements: (Piece & { kind: string; saleId: string | null; isExchange: boolean; purchaseId: string | null;
    supplierId: string | null; occurredAt: string; countId: string | null; transferId: string | null;
    transferSourceId: string | null; reason: string | null })[];
};
export type Cash = {
  cashChange: string; posChange: string;
  days: { day: CashDay; reopenings: Reopening[] }[];
  balances: { unit: string; opening: string; change: string; closing: string }[];
  movements: { id: string; dayId: string | null; saleId: string | null; kind: string; unit: string; label: string; change: string;
    amountTry: string | null; rate: string | null; rateSource: string | null; occurredAt: string; commission: string | null;
    installments: number[] }[];
};
export type Accounts = {
  balances: { partyId: string; party: string; partyKind: string; unit: string; opening: string; debit: string; credit: string;
    closing: string }[];
  movements: { id: string; partyId: string; party: string; partyKind: string; kind: string; unit: string; debit: string;
    credit: string; saleId: string | null; purchaseId: string | null; cashDayId: string | null; cashMovementId: string | null;
    goldMovementId: string | null; amountTry: string | null; rate: string | null; rateSource: string | null;
    occurredAt: string; isExchange: boolean }[];
};
export type Report = { period: Period; from: string; to: string; today: string } & (
  { kind: "sales"; data: Sales } | { kind: "purchases"; data: Purchases } | { kind: "stock"; data: Stock } |
  { kind: "cash"; data: Cash } | { kind: "accounts"; data: Accounts }
);
