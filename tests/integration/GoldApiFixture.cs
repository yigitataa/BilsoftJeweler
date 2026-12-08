using System.Net;
using System.Net.Http.Json;
using Bilsoft.Kuyumculuk.Api;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;

namespace Bilsoft.Kuyumculuk.PriceTests;

// Only the outgoing GoldAPI transport is controlled. The API, price worker and PostgreSQL are the application code.
internal static class GoldApiFixture
{
    private const string FixtureKey = "gold-api-fixture-only";

    public static async Task<int> RunHostAsync(string scenario, string directory)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Production" });
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        if (scenario == "market")
        {
            MarketProviderFixture.Configure(builder, directory, manual: false);
        }
        else
        {
            builder.Configuration["GoldApi:ApiKey"] = FixtureKey;
            builder.Configuration["GoldApi:EnableAdditionalPairs"] = "false";
            builder.Configuration["GoldApi:BusinessId"] = "a0000000-0000-4000-8000-000000000001";
            builder.Configuration["GoldApi:BranchId"] = "1";
            builder.Configuration["GoldApi:PollIntervalSeconds"] = "1";
            builder.Configuration["GoldApi:MaxRequestsPerRun"] = scenario == "refresh" ? "2" : "20";
            builder.Services.AddSingleton<IHttpMessageHandlerBuilderFilter>(new TransportFilter(scenario, directory));
        }
        await using var app = ApiApplication.Build(builder);
        await app.RunAsync();
        return 0;
    }

    private sealed class TransportFilter(string scenario, string directory) : IHttpMessageHandlerBuilderFilter
    {
        public Action<HttpMessageHandlerBuilder> Configure(Action<HttpMessageHandlerBuilder> next) => builder =>
        {
            next(builder);
            if (builder.Name == "GoldApi")
            {
                builder.PrimaryHandler.Dispose();
                builder.PrimaryHandler = new ProviderTransport(scenario, directory);
            }
        };
    }

    private sealed class ProviderTransport(string scenario, string directory) : HttpMessageHandler
    {
        private readonly long source = DateTimeOffset.UtcNow.AddSeconds(scenario == "refresh" ? -2 : -78).ToUnixTimeSeconds();
        private int requests;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (request.Method != HttpMethod.Get || request.RequestUri?.AbsoluteUri != "https://www.goldapi.io/api/price/XAU/TRY" ||
                !request.Headers.TryGetValues("x-access-token", out var keys) || !keys.SequenceEqual([FixtureKey]))
            {
                return new(HttpStatusCode.BadRequest);
            }

            var number = Interlocked.Increment(ref requests);
            File.WriteAllText(Path.Combine(directory, "gold-api-requests"), number.ToString());
            if (number == 1)
            {
                return Quote(source, 5210.125m);
            }

            if (scenario == "refresh")
            {
                while (!File.Exists(Path.Combine(directory, "gold-api-refresh")))
                {
                    await Task.Delay(25, cancellationToken);
                }

                return Quote(DateTimeOffset.UtcNow.ToUnixTimeSeconds(), 5300.375m);
            }

            return number switch
            {
                2 => Quote(source, 6000m),
                3 => Quote(source + 1, 6000m, currency: "USD"),
                4 => Quote(DateTimeOffset.UtcNow.AddMinutes(2).ToUnixTimeSeconds(), 6000m),
                5 => new(HttpStatusCode.OK) { Content = new StringContent("{") },
                6 => new(HttpStatusCode.ServiceUnavailable),
                _ => new(HttpStatusCode.Forbidden),
            };
        }

        private static HttpResponseMessage Quote(long timestamp, decimal gram, string currency = "TRY") =>
            new(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new
                {
                    timestamp,
                    metal = "XAU",
                    currency,
                    price = 170000m,
                    price_per_unit = new { gram },
                }),
            };
    }
}
