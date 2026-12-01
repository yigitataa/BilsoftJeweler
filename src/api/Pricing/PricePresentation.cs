using System.Globalization;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal static class PricePresentation
{
    public const string Symbol = "XAU_FINE_GRAM";
    public const string Direction = "SELL";
    public static readonly TimeSpan Freshness = TimeSpan.FromSeconds(90);

    public static PriceResponse Build(DateTimeOffset now, PricePublication? publication)
    {
        var price = publication is null
            ? new PublishedPrice(Symbol, null, PriceCalculator.Unit, Direction, "UNAVAILABLE", null, null, null, null)
            : new PublishedPrice(Symbol, publication.Amount.ToString("F2", CultureInfo.InvariantCulture),
                PriceCalculator.Unit, Direction,
                now < publication.ObservedAt + Freshness ? "FRESH" : "STALE",
                publication.Version, publication.ObservedAt, publication.ReceivedAt,
                publication.ObservedAt + Freshness);

        return new PriceResponse(now.ToUniversalTime(), [price]);
    }
}

internal sealed record PricePublication(
    decimal Amount, long Version, DateTimeOffset ObservedAt, DateTimeOffset ReceivedAt);
