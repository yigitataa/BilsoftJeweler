using System.Globalization;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

public sealed class DemoPriceStore(TimeProvider clock, decimal initialSpread)
{
    public const string Slug = "demo";
    public const string Symbol = "XAU_FINE_GRAM";
    public const string Direction = "SELL";

    private static readonly TimeSpan Freshness = TimeSpan.FromSeconds(90);
    private readonly object gate = new();
    private decimal spread = initialSpread;
    private Publication? publication;

    internal bool TryAccept(RateSnapshot snapshot)
    {
        lock (gate)
        {
            if (snapshot.Symbol != Symbol || snapshot.Direction != Direction ||
                snapshot.ObservedAt > snapshot.ReceivedAt ||
                snapshot.ObservedAt > DateTimeOffset.MaxValue - Freshness ||
                (publication is not null && snapshot.ObservedAt <= publication.Snapshot.ObservedAt))
            {
                return false;
            }

            var amount = PriceCalculator.Calculate(snapshot.RawAmount, snapshot.Unit, spread);
            if (amount is null)
            {
                return false;
            }

            publication = new Publication(snapshot, amount.Value, (publication?.Version ?? 0) + 1);
            return true;
        }
    }

    public bool TrySetSpread(decimal nextSpread)
    {
        lock (gate)
        {
            if (spread == nextSpread)
            {
                return true;
            }

            if (publication is not null)
            {
                var snapshot = publication.Snapshot;
                var amount = PriceCalculator.Calculate(snapshot.RawAmount, snapshot.Unit, nextSpread);
                if (amount is null)
                {
                    return false;
                }

                publication = new Publication(snapshot, amount.Value, publication.Version + 1);
            }

            spread = nextSpread;
            return true;
        }
    }

    public PriceResponse Read()
    {
        lock (gate)
        {
            var serverTime = clock.GetUtcNow().ToUniversalTime();
            if (publication is null)
            {
                return new PriceResponse(serverTime, [new PublishedPrice(
                    Symbol, null, PriceCalculator.Unit, Direction, "UNAVAILABLE", null, null, null, null)]);
            }

            var snapshot = publication.Snapshot;
            var freshUntil = snapshot.ObservedAt + Freshness;
            var status = serverTime < freshUntil ? "FRESH" : "STALE";
            return new PriceResponse(serverTime, [new PublishedPrice(
                snapshot.Symbol, publication.Amount.ToString("F2", CultureInfo.InvariantCulture),
                snapshot.Unit, snapshot.Direction, status, publication.Version,
                snapshot.ObservedAt, snapshot.ReceivedAt, freshUntil)]);
        }
    }

    private sealed record Publication(RateSnapshot Snapshot, decimal Amount, long Version);
}
