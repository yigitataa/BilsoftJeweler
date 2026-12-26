using Bilsoft.Kuyumculuk.Api.Payments;
using Bilsoft.Kuyumculuk.Api.Pricing;
using System.Text.Json;
using static Bilsoft.Kuyumculuk.PriceTests.PriceTestRunner;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal static class PriceUnitTests
{
    // Katalog kimliklerini hesap, zaman ve kaynak sıralaması senaryolarıyla eşler.
    public static TestCase[] Cases =>
    [
        Case("PAY-FLOW[89s]", "Satış ve ödeme 89 saniyede kuru kullanır", () => CheckPaymentRate(89, "FRESH")),
        Case("PAY-FLOW[90s,WAITING]", "Sağlayıcı beklenirken işlem reddedilir", () => CheckPaymentRate(90, "WAITING")),
        Case("PAY-FLOW[90s,CHECKING]", "Bağlantı belirsizken işlem reddedilir", () => CheckPaymentRate(90, "CHECKING")),
        Case("PAY-FLOW[90s,STALE]", "Sistem gecikmesinde işlem reddedilir", () => CheckPaymentRate(90, "STALE")),
        Case("FLOW[duplicate]", "Tekrarlanan eski yanıt beklemede", () => CheckFeed(100, 0, "WAITING")),
        Case("FLOW[timeout]", "Yanıt süresi aşılınca neden belirsiz", () => CheckFeed(100, 61, "CHECKING")),
        Case("FLOW[4s]", "Yayın için tanınan süre", () => CheckFeed(10, 4, "CHECKING")),
        Case("FLOW[5s]", "Güncel yanıt yayına yetişmedi", () => CheckFeed(10, 5, "STALE")),
        Case("TRUNC[valid]", "Türkçe binlik ve ondalık tutarlar doğru ayrıştırılır", () => CheckTrunc("6.044,91", "6.045,92", true, 6044.91m, 6045.92m)),
        Case("TRUNC[reverse]", "Alış satıştan büyükse reddedilir", () => CheckTrunc("2,00", "1,00", false, 0, 0)),
        Case("TRUNC[invalid]", "Geçersiz tutar reddedilir", () => CheckTrunc("yok", "1,00", false, 0, 0)),
        Case("U-01", "5000 × 1,01 = 5050, birim ve yön korunur", FirstPrice),
        Case("U-02", "Aynı 5000 kurunda makas %1 → %2, fiyat 5050.00 → 5100.00 ve sürüm 1 → 2", ChangeSpread),
        Case("U-03[5001]", "Makas sonrası 5051,01 → 5055", () => Calculate(5001m, 0.01m, 5055m)),
        Case("U-03[5000]", "Makas sonrası 5050 tam kat olarak korunur", () => Calculate(5000m, 0.01m, 5050m)),
        Case("U-03[5048]", "5048 → 5050", () => Calculate(5048m, 0m, 5050m)),
        Case("U-03[5050]", "5050 → 5050", () => Calculate(5050m, 0m, 5050m)),
        Case("U-03[5050.01]", "5050,01 → 5055", () => Calculate(5050.01m, 0m, 5055m)),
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

    private static void CheckPaymentRate(int seconds, string status)
    {
        var now = DateTimeOffset.UnixEpoch.AddDays(1);
        var value = MarketValue.Automatic(35m, "TRUNCGIL", "PROVIDER", now.AddSeconds(-seconds), 1);
        var item = MarketPrices.Find(MarketPrices.Dollar)!;
        var price = MarketPrices.Present(item, MarketPrices.Buy, value, null, now, "");
        Equal(seconds < 90 ? "FRESH" : "CHECKING", price.Status, "süre");
        var market = new PrivateMarket(now, [price with { Status = status }], 0, [], [], 0);
        var rate = PaymentStore.FindRate(market, item.Symbol, MarketPrices.Buy, out var error);
        Equal(seconds < 90, rate is not null, "kur kullanılabilir");
        if (rate is null) Equal("rate_stale", error, "işlem hatası");
    }

    private static void CheckFeed(int age, int elapsed, string expected)
    {
        var feed = new FeedMonitor();
        var now = DateTimeOffset.UnixEpoch.AddDays(1);
        var old = now.AddSeconds(-100);
        feed.Record(1, "USD", old, old, TimeSpan.FromSeconds(45));
        feed.Record(1, "USD", now.AddSeconds(-age), now.AddSeconds(-elapsed), TimeSpan.FromSeconds(45));
        Equal(expected, feed.Status(1, "USD", old, now), "akış");
        Equal("CHECKING", feed.Status(2, "USD", old, now), "şube");
        Equal("CHECKING", feed.Status(1, "EUR", old, now), "sembol");
    }

    private static void CheckTrunc(string bid, string ask, bool expected, decimal expectedBuy, decimal expectedSell)
    {
        using var json = JsonDocument.Parse(JsonSerializer.Serialize(new Dictionary<string, object>
            { ["gram-has-altin"] = new Dictionary<string, string> { ["Alış"] = bid, ["Satış"] = ask } }));
        var result = GoldApiFeed.TryQuote(json.RootElement, "gram-has-altin", out var buy, out var sell);
        Equal(expected, result, "accepted");
        if (result) { Equal(expectedBuy, buy, "buy"); Equal(expectedSell, sell, "sell"); }
    }

    // Eşzamanlı assertion bloklarını ortak asenkron koşucu imzasına uyarlar.
    private static TestCase Case(string id, string expected, Action run) => new(id, expected, () =>
    {
        run();
        return Task.CompletedTask;
    });

    // Ham kur ve makas verilen hesapta beklenen 5 TL yuvarlama sonucunu sınar.
    private static void Calculate(decimal rawAmount, decimal spread, decimal expected) =>
        Equal<decimal?>(expected, PriceCalculator.Calculate(rawAmount, PriceCalculator.Unit, spread), "amount");

    // İlk geçerli kurdan üretilen kamu satış tutarını, birimi ve yönü denetler.
    private static void FirstPrice()
    {
        var clock = new TestClock();
        var store = new DemoPriceStore(clock, 0.01m);
        var provider = new DemoRateProvider(clock, store);
        Equal(true, provider.Deliver(5000m, clock.Now), "accepted");
        var price = store.Read().Prices.Single();
        Equal("5050.00", price.Amount, "amount");
        Equal(PriceCalculator.Unit, price.Unit, "unit");
        Equal("SELL", price.Direction, "direction");
    }

    // Aynı snapshot üzerindeki makas değişimi yalnız tutar ve sürümü değiştirir. Aynı ve taşan makas da sınanır.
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

    // Geçersiz tutar veya birimin hem hesapta hem depoda reddedildiğini ve önceki yayını koruduğunu denetler.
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

    // Sahte saati verilen yaşa taşır. Durum, son geçerlilik zamanı ve mevcut yayın değerleri karşılaştırılır.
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

    // Yeni teslim edilen eski gözlemin STALE kaldığını ve kaynak zamanının UTC'ye dönüştüğünü denetler.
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

    // İlk geçerli kur oluşmadan fiyat ve zaman alanlarının boş kaldığını doğrular.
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

    // Eski, yinelenen ve gelecekteki gözlemler için güncel yayın sürümü ve zamanının korunduğunu sınar.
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
