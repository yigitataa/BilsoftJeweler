using System.Globalization;
using Bilsoft.Kuyumculuk.Api.Cash;

namespace Bilsoft.Kuyumculuk.Api.Gold;

internal sealed record GoldPurchasePrice(decimal? PerFineGram)
{
    internal static GoldPurchasePrice Read(string? setting) =>
        new(CashAmounts.TryRead(setting, allowZero: false, out var price) ? price : null);
}

internal sealed record GoldWeighing(Guid CustomerId, decimal PhysicalGrams, decimal MetalGrams, short Fineness, decimal AgreedAmount)
{
    public decimal FineGrams => MetalGrams * Fineness / 1000m;
    internal static string Weight(decimal amount) => amount.ToString("F3", CultureInfo.InvariantCulture);
    internal static string Fine(decimal amount) => amount.ToString("F6", CultureInfo.InvariantCulture);
}

internal sealed record GoldInput(Guid RequestId, GoldWeighing Weight, decimal ExpectedUnitPrice, string? Barcode,
    decimal? ExpectedSaleAmount, string Settlement);
internal sealed record GoldPermissions(bool CanBuy, bool CanExchange, bool CanWithdraw, bool CanReverse);
internal sealed record GoldSnapshot(GoldPermissions Permissions, string? PricePerFineGram, string BalanceFineGrams,
    List<GoldLot> Lots, List<GoldMovement> Movements);
internal sealed record GoldLot(GoldReceipt Receipt, string Status, string RemainingFineGrams);
internal sealed record GoldQuote(string FineGrams, string PricePerFineGram, string ReferenceValue, string AgreedAmount,
    string? Barcode, string? ProductName, string? SaleAmount, string? Difference);
internal sealed record GoldReceipt(Guid Id, Guid CustomerId, string CustomerName, string PhysicalGrams, string MetalGrams,
    short Fineness, string FineGrams, string PricePerFineGram, string AgreedAmount, string Settlement, string CashDelta,
    string? Barcode, string? ProductName, string? SaleAmount, string? Difference, DateTimeOffset OccurredAt);
internal sealed record GoldMovement(Guid Id, Guid ReceiptId, string Kind, string FineGrams, string Reason, string? CashDelta,
    string? DueReversed, DateTimeOffset OccurredAt);
internal sealed record TradeReversal(string CashDelta, string DueReversed);
internal sealed record TradeDetails(GoldReceipt Trade, GoldMovement? Exit, TradeReversal? Reversal, bool ProductReturnable);
internal sealed record TradeReverseInput(Guid RequestId, decimal ExpectedCashDelta, decimal ExpectedDue);
internal sealed record GoldResult<T>(string Status, T? Value = default) where T : class;
