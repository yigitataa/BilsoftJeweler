using Bilsoft.Kuyumculuk.Api.Cash;

namespace Bilsoft.Kuyumculuk.Api.Management;

internal sealed record ReportSnapshot(string Kind, string Period, DateOnly From, DateOnly To, DateOnly Today,
    string? Party, object Data);
internal sealed record SalesReport(StoreDayTotal Sales, StoreDayTotal Refunds, string NetSales, List<StoreActivity> Rows);
internal sealed record PurchaseReport(StoreDayTotal Purchases, StoreDayTotal Returns, string NetPurchases, List<StoreActivity> Rows);
internal sealed record StockTotals(long Count, string PhysicalGrams, string FineGrams);
internal sealed record StockReport(StockTotals Current, List<StockMovement> Movements, List<StockPieceRow> Available);
internal sealed record StockPieceRow(string Barcode, string Label, string PhysicalGrams, string FineGrams);
internal sealed record StockMovement(string Kind, string Barcode, string Label, string PhysicalGrams, string FineGrams,
    Guid? SaleId, bool IsExchange, Guid? PurchaseId, Guid? SupplierId, DateTimeOffset OccurredAt,
    Guid? CountId, Guid? TransferId, string? TransferSourceId, string? Reason);
internal sealed record CashReport(List<CashReportDay> Days, List<PaymentMovement> Movements, List<UnitBalance> Balances,
    string CashChange, string PosChange);
internal sealed record CashReportDay(CashDaySummary Day, List<CashReopening> Reopenings);
internal sealed record PaymentMovement(string Kind, string Unit, Guid Id, Guid? DayId, Guid? SaleId, string Label,
    string Change, string? AmountTry, string? Rate, string? RateSource, DateTimeOffset OccurredAt, string? Commission,
    short[] Installments);
internal sealed record UnitBalance(string Unit, string Opening, string Change, string Closing);
internal sealed record AccountReport(List<AccountBalance> Balances, List<AccountMovement> Movements);
internal sealed record AccountBalance(Guid PartyId, string Party, string PartyKind, string Unit, string Opening,
    string Debit, string Credit, string Closing);
internal sealed record AccountMovement(Guid Id, Guid PartyId, string Party, string PartyKind, string Kind, string Unit,
    string Debit, string Credit, Guid? SaleId, Guid? PurchaseId, Guid? CashDayId, Guid? CashMovementId,
    Guid? GoldMovementId, string? AmountTry, string? Rate, string? RateSource, DateTimeOffset OccurredAt, bool IsExchange);
internal sealed record OutstandingBalance(string CustomerTry, string SupplierTry, string CustomerFine, string SupplierFine);
internal sealed record CustodyBalance(string Usd, string Eur, string FineGrams);
internal sealed record PendingDocument(Guid Id, Guid SaleId, string Kind, string State, DateTimeOffset UpdatedAt);
