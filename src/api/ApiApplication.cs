using Bilsoft.Kuyumculuk.Api.Pricing;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace Bilsoft.Kuyumculuk.Api;

public static class ApiApplication
{
    public static WebApplication Build(WebApplicationBuilder builder)
    {
        var demo = builder.Configuration.GetSection("DemoPrices");
        var spread = demo.GetValue("Spread", 0.01m);
        builder.Services.TryAddSingleton(TimeProvider.System);
        builder.Services.AddSingleton(services => new DemoPriceStore(
            services.GetRequiredService<TimeProvider>(), spread));
        builder.Services.AddSingleton<DemoRateProvider>();

        var app = builder.Build();
        app.MapGet("/health/live", () => Results.Ok(new { status = "ok" }));
        app.MapGet("/api/v1/public/stores/{slug}/prices", GetPrices);

        if (demo.GetValue("SeedEnabled", true))
        {
            var clock = app.Services.GetRequiredService<TimeProvider>();
            app.Services.GetRequiredService<DemoRateProvider>()
                .Deliver(demo.GetValue("Amount", 5000m), clock.GetUtcNow());
        }

        return app;
    }

    private static Results<Ok<PriceResponse>, NotFound> GetPrices(string slug, DemoPriceStore store)
    {
        if (slug != DemoPriceStore.Slug)
        {
            return TypedResults.NotFound();
        }

        return TypedResults.Ok(store.Read());
    }
}
