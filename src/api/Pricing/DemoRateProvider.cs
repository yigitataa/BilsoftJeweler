namespace Bilsoft.Kuyumculuk.Api.Pricing;

// Test verisini fiyat deposuna ileten sentetik kur kaynağı.
public sealed class DemoRateProvider(TimeProvider clock, DemoPriceStore store)
{
    // Kaynak zamanını ve teslim anını UTC olarak kaydeder. Depo kur olayını kabul ederse true döner.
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

// Ham fiyat ve kimlik alanlarıyla birlikte kurun gözlendiği ve alındığı iki ayrı zamanı taşır.
internal sealed record RateSnapshot(
    decimal RawAmount,
    string Unit,
    string Symbol,
    string Direction,
    DateTimeOffset ObservedAt,
    DateTimeOffset ReceivedAt);
