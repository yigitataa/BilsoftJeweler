using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal sealed class GoldApiFeed(IHttpClientFactory clients, GoldApiSettings settings, PostgresPriceStore store,
    TimeProvider clock, ILogger<GoldApiFeed> logger) : BackgroundService
{
    internal const string ClientName = "GoldApi";
    private const string PriceEndpoint = "https://www.goldapi.io/api/price/XAU/TRY";

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        logger.LogInformation("GoldAPI XAU/TRY polling started.");
        for (var attempt = 1L; !stoppingToken.IsCancellationRequested; attempt++)
        {
            TimeSpan? delay = settings.PollInterval;
            try
            {
                delay = await FetchAndPublishAsync(stoppingToken);
            }
            catch (Exception error) when (!stoppingToken.IsCancellationRequested &&
                error is HttpRequestException or OperationCanceledException or JsonException or NpgsqlException or OverflowException)
            {
                // Error details can contain request data. Keep the stored publication and log only the error type.
                logger.LogWarning("GoldAPI refresh failed ({ErrorType}).", error.GetType().Name);
            }

            if (delay is null)
            {
                return;
            }

            if (settings.MaxRequestsPerRun > 0 && attempt >= settings.MaxRequestsPerRun)
            {
                logger.LogInformation("GoldAPI request limit for this process reached.");
                return;
            }

            await Task.Delay(delay.Value, clock, stoppingToken);
        }
    }

    private async Task<TimeSpan?> FetchAndPublishAsync(CancellationToken cancellationToken)
    {
        using var client = clients.CreateClient(ClientName);
        using var request = new HttpRequestMessage(HttpMethod.Get, PriceEndpoint);
        request.Headers.Add("x-access-token", settings.ApiKey);
        request.Headers.Accept.ParseAdd("application/json");
        using var response = await client.SendAsync(request, cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            logger.LogWarning("GoldAPI returned HTTP {StatusCode}.", (int)response.StatusCode);
            // A rejected key or monthly quota requires operator action. Avoid spending more requests.
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            {
                return null;
            }

            var retryAfter = response.Headers.RetryAfter;
            var retryDelay = retryAfter?.Delta ?? (retryAfter?.Date - clock.GetUtcNow());
            // A long provider pause needs a new operator run rather than an unbounded timer.
            return retryDelay > TimeSpan.FromDays(1) ? null :
                retryDelay > settings.PollInterval ? retryDelay : settings.PollInterval;
        }

        await using var content = await response.Content.ReadAsStreamAsync(cancellationToken);
        var quote = await JsonSerializer.DeserializeAsync<Quote>(content, cancellationToken: cancellationToken);
        if (quote is not { Metal: "XAU", Currency: "TRY", Timestamp: > 0, PricePerUnit.Gram: > 0 } ||
            quote.Timestamp > clock.GetUtcNow().ToUnixTimeSeconds())
        {
            logger.LogWarning("GoldAPI returned an unusable XAU/TRY quote.");
            return settings.PollInterval;
        }

        var result = await store.PublishRateAsync(settings.BusinessId, settings.BranchId,
            quote.PricePerUnit.Gram, DateTimeOffset.FromUnixTimeSeconds(quote.Timestamp), cancellationToken);
        switch (result.Status)
        {
            case "published":
                logger.LogInformation("GoldAPI publication updated to version {Version}.", result.PublicationVersion);
                break;
            case "not_found" or "rule_missing":
                logger.LogWarning("GoldAPI is inactive because its target branch or price rule was not found.");
                return null;
            default:
                logger.LogDebug("GoldAPI quote did not advance the publication.");
                break;
        }

        return settings.PollInterval;
    }

    private sealed record Quote([property: JsonPropertyName("metal")] string? Metal,
        [property: JsonPropertyName("currency")] string? Currency,
        [property: JsonPropertyName("timestamp")] long Timestamp,
        [property: JsonPropertyName("price_per_unit")] UnitPrices? PricePerUnit);

    private sealed record UnitPrices([property: JsonPropertyName("gram")] decimal Gram);
}
