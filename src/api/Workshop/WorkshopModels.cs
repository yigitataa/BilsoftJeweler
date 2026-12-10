namespace Bilsoft.Kuyumculuk.Api.Workshop;

internal sealed record WorkshopPermissions(bool CanManage, bool CanCollect, bool CanCancel, bool CanConvert);
internal sealed record WorkshopSnapshot(WorkshopPermissions Permissions, List<WorkshopJob> Jobs, List<Conversion> Conversions);
internal sealed record WorkshopJob(Guid Id, string Kind, Guid CustomerId, string CustomerName, string Description,
    int Quantity, string? PhysicalGrams, string? MetalGrams, short? Fineness, DateOnly? TargetDate,
    string Amount, string Collected, string Remaining, string Status, string? Holder,
    List<JobEvent> History, List<JobPayment> Payments);
internal sealed record JobEvent(Guid Id, string Action, string? Holder, string Note, string Actor, DateTimeOffset OccurredAt);
internal sealed record JobPayment(Guid Id, string Kind, string Amount, Guid? SourceId, Guid CashDayId);
internal sealed record OpenJob(Guid RequestId, string Kind, Guid CustomerId, string Description, int Quantity,
    decimal? PhysicalGrams, decimal? MetalGrams, short? Fineness, DateOnly? TargetDate, decimal Amount,
    decimal Deposit, string? Holder, string Note);
internal sealed record ChangeJob(Guid RequestId, string Action, string? Holder, string Note, decimal? ExpectedCash);
internal sealed record Dispatch(Guid RequestId, string Destination, decimal MetalGrams, string Holder, string Note);
internal sealed record ReceiveConversion(Guid RequestId, List<ConversionPieceInput> Pieces, decimal Labor,
    decimal LossFineGrams, string? LossReason, string Note);
internal sealed record ConversionPieceInput(Guid ProductId, decimal PhysicalGrams, decimal MetalGrams);
internal sealed record Conversion(Guid Id, Guid LotId, string Destination, string Status, string SentMetalGrams,
    string SentFineGrams, string RemainingFineGrams, string PendingFineGrams, JobEvent Dispatch,
    ConversionReturn? Return);
internal sealed record ConversionReturn(JobEvent Event, string Labor, string ReturnedFineGrams, string LossFineGrams,
    string? LossReason, List<ConversionPiece> Pieces);
internal sealed record ConversionPiece(string Barcode, string Name, string PhysicalGrams, string MetalGrams,
    short Fineness, string FineGrams);
