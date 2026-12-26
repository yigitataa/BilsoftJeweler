using System.Globalization;
using System.Net;
using System.Text.Json;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal sealed class GoldApiFeed(IHttpClientFactory clients, GoldApiSettings settings, PostgresPriceStore store,
    TimeProvider clock, ILogger<GoldApiFeed> logger) : BackgroundService
{
    internal const string ClientName = "GoldApi";
    private const string Url = "https://finans.truncgil.com/today.json";
    private static readonly CultureInfo Turkish = CultureInfo.GetCultureInfo("tr-TR");
    private static readonly (string Key, string Symbol)[] Additional =
    [
        ("gumus", MarketPrices.Silver), ("USD", MarketPrices.Dollar), ("EUR", MarketPrices.Euro),
        ("ceyrek-altin", "XAU_QUARTER"), ("yarim-altin", "XAU_HALF"), ("tam-altin", "XAU_FULL")
    ];

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var attempts = 0;
        while (!stoppingToken.IsCancellationRequested &&
               (settings.MaxRequestsPerRun <= 0 || attempts < settings.MaxRequestsPerRun))
        {
            attempts++;
            var delay = await RefreshAsync(stoppingToken);
            if (delay is null) return;
            await Task.Delay(delay.Value, clock, stoppingToken);
        }
    }

    private async Task<TimeSpan?> RefreshAsync(CancellationToken cancellationToken)
    {
        try
        {
            using var client = clients.CreateClient(ClientName);
            using var response = await client.GetAsync(Url, cancellationToken);
            if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning("Truncgil returned HTTP {StatusCode}.", (int)response.StatusCode);
                var retry = response.Headers.RetryAfter;
                var wait = retry?.Delta ?? (retry?.Date - clock.GetUtcNow());
                return response.StatusCode == HttpStatusCode.TooManyRequests && wait > settings.PollInterval
                    ? wait : settings.PollInterval;
            }

            await using var content = await response.Content.ReadAsStreamAsync(cancellationToken);
            using var document = await JsonDocument.ParseAsync(content, cancellationToken: cancellationToken);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("Update_Date", out var date) ||
                date.ValueKind != JsonValueKind.String ||
                !DateTime.TryParseExact(date.GetString(), "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture,
                    DateTimeStyles.None, out var local))
                return settings.PollInterval;
            var observedAt = new DateTimeOffset(local, TimeSpan.FromHours(3)).ToUniversalTime();
            var receivedAt = clock.GetUtcNow();
            if (observedAt > receivedAt) return settings.PollInterval;

            if (TryQuote(root, "gram-has-altin", out var goldBuy, out var goldSell))
            {
                store.Feed.Record(settings.BranchId, MarketPrices.Gold, observedAt, receivedAt, settings.PollInterval);
                var result = await store.PublishRateAsync(settings.BusinessId, settings.BranchId, goldSell, observedAt,
                    cancellationToken, new DirectionalQuote(MarketPrices.Gold, MarketPrices.Buy, goldBuy));
                if (result.Status is "not_found" or "rule_missing")
                {
                    logger.LogWarning("Truncgil target branch or price rule was not found.");
                    return null;
                }
            }
            if (settings.EnableAdditionalPairs)
            {
                foreach (var (key, symbol) in Additional)
                    if (TryQuote(root, key, out var buy, out var sell))
                    {
                        store.Feed.Record(settings.BranchId, symbol, observedAt, receivedAt, settings.PollInterval);
                        await store.PublishDirectionalRatesAsync(settings.BusinessId, settings.BranchId,
                            [new(symbol, MarketPrices.Buy, buy), new(symbol, MarketPrices.Sell, sell)],
                            observedAt, cancellationToken);
                    }
            }
        }
        catch (Exception error) when (!cancellationToken.IsCancellationRequested &&
            error is HttpRequestException or OperationCanceledException or JsonException or NpgsqlException or OverflowException or ArgumentException)
        {
            logger.LogWarning("Truncgil refresh failed ({ErrorType}).", error.GetType().Name);
        }
        return settings.PollInterval;
    }

    internal static bool TryQuote(JsonElement root, string key, out decimal buy, out decimal sell)
    {
        buy = sell = 0;
        if (!root.TryGetProperty(key, out var item) || item.ValueKind != JsonValueKind.Object ||
            !item.TryGetProperty("Alış", out var bid) || !item.TryGetProperty("Satış", out var ask) ||
            bid.ValueKind != JsonValueKind.String || ask.ValueKind != JsonValueKind.String ||
            !decimal.TryParse(bid.GetString(), NumberStyles.AllowDecimalPoint | NumberStyles.AllowThousands, Turkish, out buy) ||
            !decimal.TryParse(ask.GetString(), NumberStyles.AllowDecimalPoint | NumberStyles.AllowThousands, Turkish, out sell) ||
            buy <= 0 || sell <= 0 || buy > sell) return false;
        buy = decimal.Round(buy, 2, MidpointRounding.AwayFromZero);
        sell = decimal.Round(sell, 2, MidpointRounding.AwayFromZero);
        return MarketPrices.ValidAmount(buy) && MarketPrices.ValidAmount(sell);
    }
}
