namespace Bilsoft.Kuyumculuk.Api.Pricing;

public sealed class DemoRateProvider(TimeProvider clock, DemoPriceStore store)
{
    public bool Deliver(
        decimal rawAmount,
        DateTimeOffset observedAt,
        string unit = PriceCalculator.Unit,
        string symbol = DemoPriceStore.Symbol,
        string direction = DemoPriceStore.Direction)
    {
        return store.TryAccept(new RateSnapshot(
            rawAmount, unit, symbol, direction, observedAt.ToUniversalTime(),
            clock.GetUtcNow().ToUniversalTime()));
    }
}

internal sealed record RateSnapshot(
    decimal RawAmount,
    string Unit,
    string Symbol,
    string Direction,
    DateTimeOffset ObservedAt,
    DateTimeOffset ReceivedAt);
