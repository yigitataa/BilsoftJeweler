using Bilsoft.Kuyumculuk.Api.Pricing;
using static Bilsoft.Kuyumculuk.PriceTests.PriceTestRunner;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal static class PriceUnitTests
{
    public static TestCase[] Cases =>
    [
        Case("U-01", "5000 × 1,01 = 5050", () => Calculate(5000m, 0.01m, 5050m)),
        Case("U-02", "Aynı 5000 kurunda makas %1 → %2, fiyat 5050.00 → 5100.00 ve sürüm 1 → 2", ChangeSpread),
        Case("U-03[5001]", "Makas sonrası 5051,01 → 5055", () => Calculate(5001m, 0.01m, 5055m)),
        Case("U-03[5000]", "Makas sonrası 5050 tam kat olarak korunur", () => Calculate(5000m, 0.01m, 5050m)),
        Case("U-04[0]", "Sıfır ham kur reddedilir", () => RejectQuote(0m)),
        Case("U-04[-1]", "Negatif ham kur reddedilir", () => RejectQuote(-1m)),
        Case("U-04[TRY_PER_OUNCE]", "Uyumsuz birim reddedilir", () => RejectQuote(5000m, "TRY_PER_OUNCE")),
        Case("U-04[decimal.MaxValue]", "Taşan hesap reddedilir", () => RejectQuote(decimal.MaxValue)),
        Case("U-05[89s]", "89 saniye FRESH", () => CheckAge(89, "FRESH")),
        Case("U-05[90s]", "90 saniye STALE", () => CheckAge(90, "STALE")),
        Case("U-05[91s]", "91 saniye STALE", () => CheckAge(91, "STALE")),
        Case("U-06", "100 saniye önce gözlenen kur yeni teslim edilse de STALE", CheckDelayedDelivery),
        Case("U-07", "Geçerli kaynak oluşmadan fiyat ve sürüm boş, durum UNAVAILABLE", CheckUnavailable),
        Case("U-08[older]", "Geç gelen eski kur güncel yayını korur", () => RejectOutOfOrder(-1)),
        Case("U-08[duplicate]", "Aynı gözlem zamanının tekrarı güncel yayını korur", () => RejectOutOfOrder(0)),
        Case("U-08[future]", "Teslimden ilerideki gözlem güncel yayını korur", () => RejectOutOfOrder(2)),
    ];

    private static TestCase Case(string id, string expected, Action run) => new(id, expected, () =>
    {
        run();
        return Task.CompletedTask;
    });

    private static void Calculate(decimal rawAmount, decimal spread, decimal expected) =>
        Equal<decimal?>(expected, PriceCalculator.Calculate(rawAmount, PriceCalculator.Unit, spread), "amount");

    private static void ChangeSpread()
    {
        var clock = new TestClock();
        var store = new DemoPriceStore(clock, 0.01m);
        var provider = new DemoRateProvider(clock, store);
        Equal(true, provider.Deliver(5000m, clock.Now), "accepted");
        var initial = store.Read().Prices.Single();
        Equal("5050.00", initial.Amount, "initial.amount");
        Equal<long?>(1, initial.PublicationVersion, "initial.publicationVersion");

        clock.Now = clock.Now.AddSeconds(1);
        Equal(true, store.TrySetSpread(0.02m), "spread accepted");
        var updated = store.Read().Prices.Single();
        Equal("5100.00", updated.Amount, "updated.amount");
        Equal<long?>(2, updated.PublicationVersion, "updated.publicationVersion");
        Equal(initial.ObservedAt, updated.ObservedAt, "observedAt");
        Equal(initial.ReceivedAt, updated.ReceivedAt, "receivedAt");
        Equal(initial.FreshUntil, updated.FreshUntil, "freshUntil");
        Equal(true, store.TrySetSpread(0.02m), "same spread accepted");
        Equal(updated, store.Read().Prices.Single(), "same spread publication");
        Equal(false, store.TrySetSpread(decimal.MaxValue), "overflowing spread rejected");
        Equal(updated, store.Read().Prices.Single(), "preserved publication");
    }

    private static void RejectQuote(decimal rawAmount, string unit = PriceCalculator.Unit)
    {
        Equal<decimal?>(null, PriceCalculator.Calculate(rawAmount, unit, 0.01m), "calculation");
        var clock = new TestClock();
        var store = new DemoPriceStore(clock, 0.01m);
        var provider = new DemoRateProvider(clock, store);
        Equal(true, provider.Deliver(5000m, clock.Now), "initial accepted");
        var initial = store.Read().Prices.Single();
        clock.Now = clock.Now.AddSeconds(1);
        Equal(false, provider.Deliver(rawAmount, clock.Now, unit), "invalid accepted");
        Equal(initial, store.Read().Prices.Single(), "preserved publication");
    }

    private static void CheckAge(int seconds, string expectedStatus)
    {
        var clock = new TestClock();
        var store = new DemoPriceStore(clock, 0.01m);
        var provider = new DemoRateProvider(clock, store);
        Equal(true, provider.Deliver(5000m, clock.Now), "accepted");
        clock.Now = clock.Now.AddSeconds(seconds);
        var response = store.Read();
        var price = response.Prices.Single();
        Equal(expectedStatus, price.Status, "status");
        Equal(clock.Now, response.ServerTime, "serverTime");
        Equal<DateTimeOffset?>(TestClock.Start.AddSeconds(90), price.FreshUntil, "freshUntil");
        Equal("5050.00", price.Amount, "amount");
        Equal<long?>(1, price.PublicationVersion, "publicationVersion");
    }

    private static void CheckDelayedDelivery()
    {
        var clock = new TestClock { Now = TestClock.Start.AddSeconds(100) };
        var store = new DemoPriceStore(clock, 0.01m);
        var provider = new DemoRateProvider(clock, store);
        Equal(true, provider.Deliver(5000m, TestClock.Start.ToOffset(TimeSpan.FromHours(3))), "accepted");
        var price = store.Read().Prices.Single();
        Equal("STALE", price.Status, "status");
        Equal<DateTimeOffset?>(TestClock.Start, price.ObservedAt, "observedAt");
        Equal<TimeSpan?>(TimeSpan.Zero, price.ObservedAt?.Offset, "observedAt.offset");
        Equal<DateTimeOffset?>(clock.Now, price.ReceivedAt, "receivedAt");
        Equal<DateTimeOffset?>(TestClock.Start.AddSeconds(90), price.FreshUntil, "freshUntil");
    }

    private static void CheckUnavailable()
    {
        var clock = new TestClock();
        var store = new DemoPriceStore(clock, 0.01m);
        var provider = new DemoRateProvider(clock, store);
        Equal(false, provider.Deliver(0m, clock.Now), "invalid accepted");
        var price = store.Read().Prices.Single();
        Equal("UNAVAILABLE", price.Status, "status");
        Equal(null, price.Amount, "amount");
        Equal(null, price.PublicationVersion, "publicationVersion");
        Equal(null, price.ObservedAt, "observedAt");
        Equal(null, price.ReceivedAt, "receivedAt");
        Equal(null, price.FreshUntil, "freshUntil");
    }

    private static void RejectOutOfOrder(int observedOffset)
    {
        var clock = new TestClock();
        var store = new DemoPriceStore(clock, 0.01m);
        var provider = new DemoRateProvider(clock, store);
        Equal(true, provider.Deliver(5000m, clock.Now), "accepted");
        clock.Now = clock.Now.AddSeconds(5);
        var currentObservedAt = clock.Now;
        Equal(true, provider.Deliver(5100m, currentObservedAt), "newer accepted");
        clock.Now = clock.Now.AddSeconds(1);
        Equal(false, provider.Deliver(8000m, currentObservedAt.AddSeconds(observedOffset)), "out-of-order accepted");
        var current = store.Read().Prices.Single();
        Equal<long?>(2, current.PublicationVersion, "publicationVersion");
        Equal("5155.00", current.Amount, "amount");
        Equal<DateTimeOffset?>(currentObservedAt, current.ObservedAt, "observedAt");
        Equal<DateTimeOffset?>(currentObservedAt, current.ReceivedAt, "receivedAt");
    }
}
