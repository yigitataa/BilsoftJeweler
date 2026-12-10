namespace Bilsoft.Kuyumculuk.Api.Cash;

internal sealed record CashPermissions(bool CanOpen, bool CanWriteMovement, bool CanClose);
internal sealed record CashSnapshot(DateOnly BusinessDate, CashPermissions Permissions, CashDay? Day);
internal sealed record CashDaySummary(Guid Id, DateOnly BusinessDate, bool IsOpen, string ExpectedCash,
    string CardTotal, string OpeningAmount, string? CountedCash, string? Difference, int ReopenCount);
internal sealed record CashDay(Guid Id, DateOnly BusinessDate, string OpeningAmount, string OpenedBy,
    DateTimeOffset OpenedAt, string ExpectedCash, string CardTotal, DateTimeOffset? ClosedAt,
    string? ClosedBy, string? CountedCash, List<CashMovement> Movements, int ReopenCount, List<CashReopening> Reopenings);
internal sealed record CashReopening(int Sequence, DateTimeOffset ClosedAt, string ClosedBy,
    string CountedCash, string ExpectedCash, string CardTotal, DateTimeOffset ReopenedAt, string ReopenedBy, string Difference);
internal sealed record CashMovement(Guid Id, long BranchId, Guid DayId, DateOnly BusinessDate,
    string Kind, string Amount, string Reason, string Reference, string ActorSubject, DateTimeOffset OccurredAt);
internal sealed record CashReconciliation(string ExpectedCash, string CountedCash, string Difference);
internal sealed record CashResult<T>(string Status, T? Value = default, DateOnly? BusinessDate = null,
    CashReconciliation? Reconciliation = null, string? Confirmation = null) where T : class;

internal sealed record CashMovementInput(Guid Id, string Kind, decimal Amount, string Reason, string Reference);

// Commercial callers supply the source reference and a stable movement id.
internal enum CommerceCashKind
{
    SaleCash, SaleCard, RefundCash, RefundCard, PurchaseCash, SupplierPayment, CustomerCollection,
    GoldPurchase, ExchangeIn, ExchangeOut, ExchangeReverseIn, ExchangeReverseOut, FxBuy, FxSell, FinePayment, RepairFee, OrderDeposit, OrderBalance, OrderDepositRefund
}
internal sealed record CommerceCashInput(Guid Id, CommerceCashKind Kind, decimal Amount, string Reference);
internal sealed record CommerceCashDay(Guid Id, DateOnly BusinessDate);
