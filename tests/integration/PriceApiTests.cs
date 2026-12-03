using System.Net;
using System.Text.Json;
using Bilsoft.Kuyumculuk.Api;
using Bilsoft.Kuyumculuk.Api.Pricing;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using static Bilsoft.Kuyumculuk.PriceTests.PriceTestRunner;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal static class PriceApiTests
{
    private const string DemoPath = "/api/v1/public/stores/demo/prices";

    // Kestrel üzerinde bellekteki demo deposuna karşı çalıştırılan kamu API örnekleri.
    public static TestCase[] Cases =>
    [
        new("API-01[demo]", "HTTP 200, sözleşme alanları, 5050.00 → 5100.00 ve sürüm 1 → 2", CheckDemo),
        new("API-01[unknown]", "Bilinmeyen şube HTTP 404", CheckUnknown),
        new("API-02[89s]", "HTTP 200 ve FRESH", () => CheckAge(89, "FRESH")),
        new("API-02[90s]", "HTTP 200 ve STALE", () => CheckAge(90, "STALE")),
        new("API-02[91s]", "HTTP 200 ve STALE", () => CheckAge(91, "STALE")),
        new("API-02[no-source]", "HTTP 200, UNAVAILABLE ve JSON null alanlar", CheckUnavailable),
    ];

    // Aynı gözlemden yeniden fiyat ürettirir ve genel HTTP sözleşmesinde yeni sürümü arar.
    private static async Task CheckDemo()
    {
        var clock = new TestClock();
        await WithHost(clock, seed: true, async (client, services) =>
        {
            var price = await GetDemoPrice(client, clock);
            Equal("5050.00", price.GetProperty("amount").GetString(), "amount");
            Equal("FRESH", price.GetProperty("status").GetString(), "status");
            Equal(1L, price.GetProperty("publicationVersion").GetInt64(), "publicationVersion");
            CheckTimes(price, TestClock.Start);

            clock.Now = clock.Now.AddSeconds(1);
            Equal(true, services.GetRequiredService<DemoPriceStore>().TrySetSpread(0.02m), "spread accepted");
            price = await GetDemoPrice(client, clock);
            Equal("5100.00", price.GetProperty("amount").GetString(), "updated.amount");
            Equal(2L, price.GetProperty("publicationVersion").GetInt64(), "updated.publicationVersion");
            CheckTimes(price, TestClock.Start);
        });
    }

    // Demo dışındaki slug için HTTP 404 beklenir.
    private static Task CheckUnknown() => WithHost(new TestClock(), seed: true, async (client, _) =>
    {
        using var response = await client.GetAsync("/api/v1/public/stores/bilinmeyen/prices");
        Equal((int)HttpStatusCode.NotFound, (int)response.StatusCode, "HTTP status");
    });

    // HTTP yanıtındaki zaman sınırını denetlemek için gözlem ve teslim anlarını test saatiyle ayarlar.
    private static Task CheckAge(int seconds, string status)
    {
        var clock = new TestClock { Now = TestClock.Start.AddSeconds(seconds) };
        return WithHost(clock, seed: false, async (client, services) =>
        {
            var provider = services.GetRequiredService<DemoRateProvider>();
            Equal(true, provider.Deliver(5000m, TestClock.Start), "accepted");
            var price = await GetDemoPrice(client, clock);
            Equal(status, price.GetProperty("status").GetString(), "status");
            Equal("5050.00", price.GetProperty("amount").GetString(), "amount");
            Equal(1L, price.GetProperty("publicationVersion").GetInt64(), "publicationVersion");
            CheckTimes(price, clock.Now);
        });
    }

    // Kursuz bilinen şube için HTTP 200 ve null yayın alanlarını doğrular.
    private static Task CheckUnavailable()
    {
        var clock = new TestClock();
        return WithHost(clock, seed: false, async (client, _) =>
        {
            var price = await GetDemoPrice(client, clock);
            Equal("UNAVAILABLE", price.GetProperty("status").GetString(), "status");
            foreach (var field in new[] { "amount", "publicationVersion", "observedAt", "receivedAt", "freshUntil" })
            {
                Equal(JsonValueKind.Null, price.GetProperty(field).ValueKind, field);
            }
        });
    }

    // Gerçek API kurulumunu geçici portta, sentetik saat ve isteğe bağlı başlangıç kuru ile açar.
    private static async Task WithHost(TestClock clock, bool seed, Func<HttpClient, IServiceProvider, Task> run)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Testing" });
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Configuration["DemoPrices:Enabled"] = "true";
        builder.Configuration["DemoPrices:SeedEnabled"] = seed.ToString();
        builder.Configuration["DemoPrices:Spread"] = "0.01";
        builder.Configuration["DemoPrices:Amount"] = "5000";
        builder.Services.AddSingleton<TimeProvider>(clock);

        await using var app = ApiApplication.Build(builder);
        await app.StartAsync();
        using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
        await run(client, app.Services);
    }

    // HTTP kodunu, içerik türünü ve JSON alanlarının tam listesini doğrular. Dönen öğe belgeden kopyalanır.
    private static async Task<JsonElement> GetDemoPrice(HttpClient client, TestClock clock)
    {
        using var response = await client.GetAsync(DemoPath);
        Equal((int)HttpStatusCode.OK, (int)response.StatusCode, "HTTP status");
        Equal("application/json", response.Content.Headers.ContentType?.MediaType, "content type");
        var json = await response.Content.ReadAsStringAsync();
        Console.WriteLine(json);
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        Equal("prices,serverTime", string.Join(',', root.EnumerateObject().Select(field => field.Name).Order()), "response fields");
        CheckUtcTime(clock.Now, root.GetProperty("serverTime"), "serverTime");
        var prices = root.GetProperty("prices");
        Equal(1, prices.GetArrayLength(), "price count");
        var price = prices[0];
        Equal("amount,direction,freshUntil,observedAt,publicationVersion,receivedAt,status,symbol,unit",
            string.Join(',', price.EnumerateObject().Select(field => field.Name).Order()), "price fields");
        Equal("XAU_FINE_GRAM", price.GetProperty("symbol").GetString(), "symbol");
        Equal("TRY_PER_FINE_GRAM", price.GetProperty("unit").GetString(), "unit");
        Equal("SELL", price.GetProperty("direction").GetString(), "direction");
        return price.Clone();
    }

    // Kamu yanıtındaki kaynak, teslim ve bitiş zamanlarının beklentisini karşılaştırır.
    private static void CheckTimes(JsonElement price, DateTimeOffset receivedAt)
    {
        CheckUtcTime(TestClock.Start, price.GetProperty("observedAt"), "observedAt");
        CheckUtcTime(receivedAt, price.GetProperty("receivedAt"), "receivedAt");
        CheckUtcTime(TestClock.Start.AddSeconds(90), price.GetProperty("freshUntil"), "freshUntil");
    }

    // Hem zaman anı hem UTC ofseti denetlenir.
    private static void CheckUtcTime(DateTimeOffset expected, JsonElement field, string name)
    {
        var timestamp = field.GetDateTimeOffset();
        Equal(expected, timestamp, name);
        Equal(TimeSpan.Zero, timestamp.Offset, $"{name}.offset");
    }
}
