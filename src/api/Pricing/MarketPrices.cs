using System.Globalization;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal static class MarketPrices
{
    public const string Buy = "BUY";
    public const string Sell = PricePresentation.Direction;
    public const string Gold = PricePresentation.Symbol;
    public const string Silver = "XAG_GRAM";
    public const string Dollar = "USD_TRY";
    public const string Euro = "EUR_TRY";
    public const decimal MaxAmount = 9_999_999_999_999_999.99m;

    public static IReadOnlyList<MarketItem> Items { get; } =
    [
        new(Gold, "Has Gram Altın", PriceCalculator.Unit),
        new("XAU_QUARTER", "Çeyrek Altın", "TRY_PER_PIECE", 1.754m),
        new("XAU_HALF", "Yarım Altın", "TRY_PER_PIECE", 3.508m),
        new("XAU_FULL", "Tam Altın", "TRY_PER_PIECE", 7.016m),
        new(Silver, "Gram Gümüş", "TRY_PER_GRAM"),
        new(Dollar, "USD/TRY", "TRY_PER_USD"),
        new(Euro, "EUR/TRY", "TRY_PER_EUR")
    ];

    public static IReadOnlyList<string> Directions { get; } = [Buy, Sell];
    public static string[] Symbols() => Items.Select(item => item.Symbol).ToArray();
    public static MarketItem? Find(string? symbol) => Items.FirstOrDefault(item => item.Symbol == symbol);
    public static bool ValidAmount(decimal amount) => amount is >= 0.01m and <= MaxAmount &&
        decimal.Round(amount, 2) == amount;

    public static MarketPrice Present(MarketItem item, string direction, MarketValue? automatic,
        MarketValue? manual, DateTimeOffset now, string prerequisite)
    {
        var activeManual = manual is not null && manual.ObservedAt <= now && manual.ValidUntil > now;
        var value = activeManual ? manual : automatic;
        // Süresi geçmiş bir manuel fiyatın altında bayat otomatik fiyat varsa tutarı tekrar yayına alma.
        if (value is null || value.ObservedAt > now ||
            (manual is not null && !activeManual && value.ValidUntil <= now))
        {
            return new(item.Symbol, item.Name, item.Unit, direction, "UNAVAILABLE", null, null, null, null, null, null,
                manual is not null && automatic is not null
                    ? "Manuel fiyat süresi doldu. Güncel otomatik gözlem gerekiyor."
                    : prerequisite);
        }

        return new(item.Symbol, item.Name, item.Unit, direction, value.ValidUntil > now ? "FRESH" : "CHECKING",
            value.Amount.ToString("F2", CultureInfo.InvariantCulture), value.Source, value.SourceKind,
            value.ObservedAt, value.ValidUntil, value.Version, null);
    }
}

internal sealed record MarketItem(string Symbol, string Name, string Unit, decimal? GrossGrams = null)
{
    public decimal? FineGrams => GrossGrams * 0.9166m;
}

internal sealed record MarketValue(decimal Amount, string Source, string SourceKind,
    DateTimeOffset ObservedAt, DateTimeOffset ValidUntil, long Version)
{
    public static MarketValue Automatic(decimal amount, string source, string kind, DateTimeOffset at, long version) =>
        new(amount, source, kind, at, at + PricePresentation.Freshness, version);
}

internal sealed record MarketPrice(string Symbol, string Name, string Unit, string Direction, string Status,
    string? Amount, string? Source, string? SourceKind, DateTimeOffset? ObservedAt, DateTimeOffset? FreshUntil,
    long? PublicationVersion, string? Prerequisite);

internal sealed record MarketPublication(DateTimeOffset ServerTime, IReadOnlyList<MarketPrice> Prices, long StreamVersion = 0);
internal sealed record PrivateMarket(DateTimeOffset ServerTime, IReadOnlyList<MarketPrice> Prices,
    long SelectionVersion, string[] PublishedSymbols, IReadOnlyList<ManualRevision> ManualVersions, long StreamVersion);
internal sealed record ManualRevision(string Symbol, string Direction, long Version);
internal sealed record ManualPriceChange(string? Symbol, string? Direction, string? Unit, decimal? Amount,
    string? Reason, int? ValidForSeconds, long? ExpectedVersion);
internal sealed record MarketSelectionChange(string[]? Symbols, long? ExpectedVersion);
internal sealed record MarketWriteResult(string Status, long? Version = null);
internal sealed record DirectionalQuote(string Symbol, string Direction, decimal Amount);

internal sealed class JewelleryPriceRules(IConfiguration configuration)
{
    private readonly Dictionary<string, JewelleryRule?> rules = MarketPrices.Items
        .Where(item => item.FineGrams.HasValue)
        .ToDictionary(item => item.Symbol, item => Read(configuration.GetSection($"JewelleryPrices:{item.Symbol}")));

    public JewelleryRule? Find(string symbol) => rules.GetValueOrDefault(symbol);

    private static JewelleryRule? Read(IConfigurationSection section) =>
        bool.TryParse(section["Approved"], out var approved) && approved &&
        TryAdjustment(section["BuyDiscountTry"], out var discount) &&
        TryAdjustment(section["SellPremiumTry"], out var premium)
            ? new(discount, premium) : null;

    private static bool TryAdjustment(string? text, out decimal amount) =>
        decimal.TryParse(text, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out amount) &&
        (amount == 0 || MarketPrices.ValidAmount(amount));
}

internal sealed record JewelleryRule(decimal BuyDiscountTry, decimal SellPremiumTry)
{
    public MarketValue? Derive(MarketItem item, string direction, MarketValue? gold)
    {
        if (gold is null || gold.Amount > MarketPrices.MaxAmount || item.FineGrams is not { } coefficient)
        {
            return null;
        }

        var rounded = direction == MarketPrices.Buy
            ? decimal.Floor((gold.Amount * coefficient - BuyDiscountTry) * 100) / 100
            : decimal.Ceiling((gold.Amount * coefficient + SellPremiumTry) * 100) / 100;
        return MarketPrices.ValidAmount(rounded)
            ? gold with { Amount = rounded, Source = "ZIYNET_RULE", SourceKind = "RULE" }
            : null;
    }
}
