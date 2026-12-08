using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal sealed class GoldApiFeed(IHttpClientFactory clients, GoldApiSettings settings, PostgresPriceStore store,
    TimeProvider clock, ILogger<GoldApiFeed> logger) : BackgroundService
{
    internal const string ClientName = "GoldApi";
    private const string BaseUrl = "https://www.goldapi.io/api/";
    private const decimal GramsPerTroyOunce = 31.1034768m;
    private static readonly Pair Gold = new("price/XAU/TRY", MarketPrices.Gold, "XAU", true);
    private static readonly Pair[] AdditionalPairs =
    [
        new("price/XAG/TRY", MarketPrices.Silver, "XAG", true),
        new("rates/USD/TRY", MarketPrices.Dollar, "USD", false),
        new("rates/EUR/TRY", MarketPrices.Euro, "EUR", false)
    ];

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        Pair[] pairs = settings.EnableAdditionalPairs ? [Gold, .. AdditionalPairs] : [Gold];
        var scheduled = pairs.ToDictionary(pair => pair, _ => clock.GetUtcNow());
        var attempts = 0L;
        logger.LogInformation("GoldAPI polling started for {PairCount} pairs.", pairs.Length);
        while (scheduled.Count > 0 && !stoppingToken.IsCancellationRequested)
        {
            if (settings.MaxRequestsPerRun > 0 && attempts >= settings.MaxRequestsPerRun)
            {
                logger.LogInformation("GoldAPI request limit for this process reached.");
                return;
            }

            var (pair, next) = scheduled.MinBy(entry => entry.Value);
            var wait = next - clock.GetUtcNow();
            if (wait > TimeSpan.Zero)
            {
                await Task.Delay(wait, clock, stoppingToken);
            }

            attempts++;
            var (delay, pauseAll) = await RefreshAsync(pair, stoppingToken);
            if (pauseAll)
            {
                if (delay is null)
                {
                    logger.LogInformation("GoldAPI polling stopped by the provider.");
                    return;
                }
                var retryAt = clock.GetUtcNow() + delay.Value;
                foreach (var pending in scheduled.Keys.ToArray())
                {
                    if (scheduled[pending] < retryAt) scheduled[pending] = retryAt;
                }

                continue;
            }

            if (delay is { } interval)
            {
                scheduled[pair] = clock.GetUtcNow() + interval;
            }
            else
            {
                scheduled.Remove(pair);
            }
        }

        logger.LogInformation("GoldAPI has no remaining active pairs.");
    }

    private async Task<(TimeSpan? Delay, bool PauseAll)> RefreshAsync(Pair pair, CancellationToken cancellationToken)
    {
        try
        {
            using var client = clients.CreateClient(ClientName);
            using var request = new HttpRequestMessage(HttpMethod.Get, BaseUrl + pair.Path);
            request.Headers.Add("x-access-token", settings.ApiKey);
            request.Headers.Accept.ParseAdd("application/json");
            logger.LogDebug("GoldAPI requesting {Pair}.", pair.Path);
            using var response = await client.SendAsync(request, cancellationToken);
            if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning("GoldAPI {Pair} returned HTTP {StatusCode}.", pair.Path, (int)response.StatusCode);
                if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
                {
                    return (null, response.StatusCode == HttpStatusCode.Unauthorized);
                }

                var retryAfter = response.Headers.RetryAfter;
                var retryDelay = retryAfter?.Delta ?? (retryAfter?.Date - clock.GetUtcNow());
                var interval = retryDelay > TimeSpan.FromDays(1) ? null :
                    retryDelay > settings.PollInterval ? retryDelay : settings.PollInterval;
                return (interval, response.StatusCode == HttpStatusCode.TooManyRequests);
            }

            await using var content = await response.Content.ReadAsStreamAsync(cancellationToken);
            var quote = await JsonSerializer.DeserializeAsync<Quote>(content, cancellationToken: cancellationToken);
            if (!Matches(pair, quote))
            {
                logger.LogWarning("GoldAPI returned an unusable {Pair} observation.", pair.Path);
                return (settings.PollInterval, false);
            }

            var observedAt = DateTimeOffset.FromUnixTimeSeconds(quote!.Timestamp);
            var buy = Normalize(quote.Bid, pair.IsMetal);
            var sell = Normalize(quote.Ask, pair.IsMetal);
            var ordered = quote.Bid <= quote.Ask;
            if (pair == Gold)
            {
                if (quote.PricePerUnit?.Gram is not > 0)
                {
                    logger.LogWarning("GoldAPI returned an unusable XAU/TRY gram observation.");
                    return (settings.PollInterval, false);
                }

                // The v1 sell rule uses the gram spot. The buy side requires an explicitly directional bid.
                var bid = buy is { } bidAmount && quote.Unit == "troy_ounce" && (quote.Ask is null || ordered)
                    ? new DirectionalQuote(pair.Symbol, MarketPrices.Buy, bidAmount) : null;
                var result = await store.PublishRateAsync(settings.BusinessId, settings.BranchId,
                    quote.PricePerUnit.Gram, observedAt, cancellationToken, bid);
                if (result.Status == "published")
                {
                    logger.LogInformation("GoldAPI publication updated to version {Version}.", result.PublicationVersion);
                }
                else if (result.Status is "not_found" or "rule_missing")
                {
                    logger.LogWarning("GoldAPI XAU/TRY target branch or price rule was not found.");
                    return (null, false);
                }
            }
            else if (buy is { } buyAmount && sell is { } sellAmount && ordered)
            {
                await store.PublishDirectionalRatesAsync(settings.BusinessId, settings.BranchId,
                    [new(pair.Symbol, MarketPrices.Buy, buyAmount), new(pair.Symbol, MarketPrices.Sell, sellAmount)],
                    observedAt, cancellationToken);
            }
            else
            {
                logger.LogWarning("GoldAPI returned an unusable bid/ask pair for {Pair}.", pair.Path);
            }
        }
        catch (Exception error) when (!cancellationToken.IsCancellationRequested &&
            error is HttpRequestException or OperationCanceledException or JsonException or NpgsqlException or OverflowException)
        {
            // Request details can contain secret data.
            logger.LogWarning("GoldAPI {Pair} refresh failed ({ErrorType}).", pair.Path, error.GetType().Name);
        }

        return (settings.PollInterval, false);
    }

    private bool Matches(Pair pair, Quote? quote)
    {
        if (quote is not { Timestamp: > 0 } || quote.Timestamp > clock.GetUtcNow().ToUnixTimeSeconds())
        {
            return false;
        }

        if (pair.IsMetal)
        {
            return quote.Metal == pair.Base && quote.Currency == "TRY" &&
                (quote.Unit == "troy_ounce" || (pair == Gold && quote.Unit is null));
        }

        return quote.Base == pair.Base && quote.QuoteCurrency == "TRY" &&
            (quote.Unit is null || quote.Unit == MarketPrices.Find(pair.Symbol)?.Unit);
    }

    private static decimal? Normalize(decimal? value, bool metal)
    {
        if (value is not > 0) return null;
        var amount = decimal.Round(metal ? value.Value / GramsPerTroyOunce : value.Value, 2, MidpointRounding.AwayFromZero);
        return MarketPrices.ValidAmount(amount) ? amount : null;
    }

    private sealed record Pair(string Path, string Symbol, string Base, bool IsMetal);

    private sealed record Quote([property: JsonPropertyName("metal")] string? Metal,
        [property: JsonPropertyName("currency")] string? Currency,
        [property: JsonPropertyName("base")] string? Base,
        [property: JsonPropertyName("quote")] string? QuoteCurrency,
        [property: JsonPropertyName("unit")] string? Unit,
        [property: JsonPropertyName("timestamp")] long Timestamp,
        [property: JsonPropertyName("bid")] decimal? Bid,
        [property: JsonPropertyName("ask")] decimal? Ask,
        [property: JsonPropertyName("price_per_unit")] UnitPrices? PricePerUnit);

    private sealed record UnitPrices([property: JsonPropertyName("gram")] decimal Gram);
}
