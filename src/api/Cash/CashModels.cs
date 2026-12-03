namespace Bilsoft.Kuyumculuk.Api.Cash;

internal sealed record CashPermissions(bool CanOpen, bool CanWriteMovement, bool CanClose);
internal sealed record CashSnapshot(DateOnly BusinessDate, CashPermissions Permissions, CashDay? Day);
internal sealed record CashDay(Guid Id, DateOnly BusinessDate, string OpeningAmount, string OpenedBy,
    DateTimeOffset OpenedAt, string ExpectedCash, string CardTotal, DateTimeOffset? ClosedAt,
    string? ClosedBy, string? CountedCash, List<CashMovement> Movements);
internal sealed record CashMovement(Guid Id, long BranchId, Guid DayId, DateOnly BusinessDate,
    string Kind, string Amount, string Reason, string Reference, string ActorSubject, DateTimeOffset OccurredAt);
internal sealed record CashReconciliation(string ExpectedCash, string CountedCash, string Difference);
internal sealed record CashResult<T>(string Status, T? Value = default, DateOnly? BusinessDate = null,
    CashReconciliation? Reconciliation = null) where T : class;

internal sealed record CashMovementInput(Guid Id, string Kind, decimal Amount, string Reason, string Reference);

// Each sale or return supplies its immutable reference and a stable movement id per tender.
internal enum CommerceCashKind { SaleCash, SaleCard, RefundCash, RefundCard }
internal sealed record CommerceCashInput(Guid Id, CommerceCashKind Kind, decimal Amount, string Reference);
