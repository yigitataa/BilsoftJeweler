using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal static class MarketProviderFixture
{
    private const string FixtureKey = "market-provider-fixture-only";

    public static void Configure(WebApplicationBuilder builder, string directory, bool manual)
    {
        builder.Configuration["GoldApi:ApiKey"] = FixtureKey;
        builder.Configuration["GoldApi:BusinessId"] = "a0000000-0000-4000-8000-000000000001";
        builder.Configuration["GoldApi:BranchId"] = "1";
        builder.Configuration["GoldApi:EnableAdditionalPairs"] = "true";
        builder.Configuration["GoldApi:PollIntervalSeconds"] = manual ? "15" : "1";
        builder.Configuration["GoldApi:MaxRequestsPerRun"] = manual ? "0" :
            builder.Configuration["MarketFixture:RequestLimit"] ?? "24";
        builder.Services.AddSingleton<IHttpMessageHandlerBuilderFilter>(new Filter(directory, manual));
    }

    private sealed class Filter(string directory, bool manual) : IHttpMessageHandlerBuilderFilter
    {
        public Action<HttpMessageHandlerBuilder> Configure(Action<HttpMessageHandlerBuilder> next) => builder =>
        {
            next(builder);
            if (builder.Name != "GoldApi") return;
            builder.PrimaryHandler.Dispose();
            builder.PrimaryHandler = new Transport(directory, manual);
        };
    }

    private sealed class Transport(string directory, bool manual) : HttpMessageHandler
    {
        private readonly long silverObservedAt = DateTimeOffset.UtcNow.AddSeconds(-120).ToUnixTimeSeconds();

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var uri = request.RequestUri;
            if (uri is null || uri.Scheme != "https" || uri.Host != "www.goldapi.io" ||
                request.Method != HttpMethod.Get || !request.Headers.TryGetValues("x-access-token", out var keys) ||
                !keys.SequenceEqual([FixtureKey]))
            {
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.BadRequest));
            }

            var path = uri.AbsolutePath;
            var phasePath = Path.Combine(directory, "market-provider-phase");
            var phase = File.Exists(phasePath) ? File.ReadAllText(phasePath).Trim().Split(' ') : [];
            var observation = DateTimeOffset.UtcNow.AddSeconds(-1).ToUnixTimeSeconds();
            var state = manual ? "manual" : phase.FirstOrDefault() ?? "waiting";
            if (phase.Length == 2) observation = long.Parse(phase[1], CultureInfo.InvariantCulture);
            if (!manual) File.AppendAllText(Path.Combine(directory, "market-provider-deliveries"), $"{state} {path}\n");
            var changed = state is "duplicate" or "older" or "updated";
            var amount = changed ? 5100m : 5000m;

            return Task.FromResult(path switch
            {
                _ when state == "waiting" => new HttpResponseMessage(HttpStatusCode.ServiceUnavailable),
                "/api/price/XAU/TRY" => Ok(new
                {
                    timestamp = observation, metal = "XAU", currency = "TRY", unit = "troy_ounce",
                    bid = 4900m * 31.1034768m, ask = 5010m * 31.1034768m, price_per_unit = new { gram = amount }
                }),
                "/api/price/XAG/TRY" when state == "silver-outage" => new(HttpStatusCode.ServiceUnavailable),
                "/api/price/XAG/TRY" => Ok(new
                {
                    timestamp = manual ? silverObservedAt : observation,
                    metal = "XAG", currency = "TRY", unit = state == "wrong-unit" ? "gram" : "troy_ounce",
                    bid = (changed ? 55m : 48m) * 31.1034768m, ask = (changed ? 56m : 49m) * 31.1034768m
                }),
                "/api/rates/USD/TRY" => Ok(new
                {
                    timestamp = observation, @base = state == "wrong-pair" ? "TRY" : "USD",
                    quote = state == "wrong-pair" ? "USD" : "TRY",
                    bid = changed ? 35.10m : state == "crossed" ? 34.40m : 34.10m, ask = changed ? 35.30m : 34.30m
                }),
                "/api/rates/EUR/TRY" when manual => new(HttpStatusCode.ServiceUnavailable),
                "/api/rates/EUR/TRY" => Ok(new
                {
                    timestamp = observation, @base = "EUR", quote = "TRY", bid = 36.75m, ask = 36.95m
                }),
                _ => new HttpResponseMessage(HttpStatusCode.BadRequest)
            });
        }

        private static HttpResponseMessage Ok(object quote) => new(HttpStatusCode.OK) { Content = JsonContent.Create(quote) };
    }
}
