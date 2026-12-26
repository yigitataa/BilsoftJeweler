using System.Diagnostics;
using System.Text.Json;
using Bilsoft.Kuyumculuk.Api;
using Bilsoft.Kuyumculuk.Api.Pricing;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace Bilsoft.Kuyumculuk.PriceTests;

// Kontrol kanalı yalnız stdin/stdout. Fiyat yazımı için HTTP test ucu açılmaz.
internal static class PriceBenchmark
{
    public static async Task<int> RunAsync(string transport)
    {
        if (transport is not ("rest" or "hybrid")) return 2;
        var directory = Environment.GetEnvironmentVariable("PRICE_BENCH_DIRECTORY");
        if (directory is null || !Path.IsPathFullyQualified(directory) ||
            !Path.GetFileName(directory).StartsWith("sr-") || !File.Exists(Path.Combine(directory, ".s.PGSQL.55432")))
            return 2;
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Testing" });
        builder.Configuration.Sources.Clear();
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Pricing"] = new NpgsqlConnectionStringBuilder
            {
                Host = directory, Port = 55432, Database = "pricing_test", Username = "bilsoft_app",
                MaxPoolSize = 16, Timeout = 10
            }.ConnectionString,
            ["PriceStream:Enabled"] = (transport == "hybrid").ToString()
        });
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Logging.SetMinimumLevel(LogLevel.Error).AddFilter("Bilsoft.Kuyumculuk.Api.Pricing.MarketListener", LogLevel.Warning)
            .AddConsole(options => options.LogToStandardErrorThreshold = LogLevel.Warning);
        await using var app = ApiApplication.Build(builder);
        await app.StartAsync();
        var prices = app.Services.GetRequiredService<PostgresPriceStore>();
        var listener = app.Services.GetService<MarketListener>();
        using var process = Process.GetCurrentProcess();
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(3));
        var ct = timeout.Token;
        if (listener is not null)
        {
            for (var i = 0; i < 100 && !listener.Ready; i++) await Task.Delay(50, ct);
            if (!listener.Ready) throw new InvalidOperationException("LISTEN unavailable");
        }
        var quoteAt = DateTimeOffset.UtcNow.AddSeconds(-2);
        Console.WriteLine(JsonSerializer.Serialize(new { url = app.Urls.Single() }));
        while (await Console.In.ReadLineAsync(ct) is { } cmd && cmd != "stop")
        {
            if (cmd == "disconnect-listener")
            {
                // Yalnız bu geçici kümede, aynı test rolünün tek LISTEN oturumunu sonlandır.
                var source = app.Services.GetRequiredService<NpgsqlDataSource>();
                await using var close = source.CreateCommand("""
                    SELECT pg_terminate_backend((SELECT pid FROM pg_stat_activity
                        WHERE datname = current_database() AND usename = current_user
                          AND application_name = 'bilsoft-price-listener'))
                    """);
                Console.WriteLine(JsonSerializer.Serialize(new { closed = await close.ExecuteScalarAsync(ct) is true }));
                continue;
            }
            if (cmd == "stats")
            {
                process.Refresh();
                Console.WriteLine(JsonSerializer.Serialize(new
                {
                    cpu = process.TotalProcessorTime.TotalMilliseconds, rss = process.WorkingSet64
                }));
                continue;
            }
            if (cmd is "manual" or "subset" or "rule" or "usd")
            {
                const string actor = "fixture-a";
                var status = cmd switch
                {
                    "rule" => (await prices.ChangeRuleAsync(actor, 1, 1, 0.02m, ct)).Status,
                    "manual" => (await prices.SetManualPriceAsync(actor, 1,
                        new("XAU_FINE_GRAM", "SELL", "TRY_PER_FINE_GRAM", 5222.50m, "test", 2, 0), ct)).Status,
                    "subset" => (await prices.SetSelectionAsync(actor, 1, new(["USD_TRY"], 0), ct)).Status,
                    _ => await prices.PublishDirectionalRatesAsync(
                        Guid.Parse("a0000000-0000-4000-8000-000000000001"), 1,
                        [new("USD_TRY", "BUY", 35m), new("USD_TRY", "SELL", 36m)], quoteAt, ct)
                        ? "accepted" : "rejected"
                };
                Console.WriteLine(JsonSerializer.Serialize(new { status }));
                continue;
            }
            var b = cmd.StartsWith("b ");
            var id = b ? 2 : 1;
            var amount = int.Parse(cmd[2..]);
            var business = Guid.Parse(b ? "b0000000-0000-4000-8000-000000000002" : "a0000000-0000-4000-8000-000000000001");
            var result = await prices.PublishRateAsync(business, id, amount, DateTimeOffset.UtcNow, ct);
            var commitMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            Console.WriteLine(JsonSerializer.Serialize(new { commitMs, version = result.PublicationVersion, status = result.Status }));
        }
        await app.StopAsync();
        return 0;
    }
}
