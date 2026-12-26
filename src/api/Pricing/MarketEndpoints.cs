using System.Security.Claims;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal static class MarketEndpoints
{
    public static void MapMarketEndpoints(this WebApplication app, bool useTestStore)
    {
        app.MapGet("/api/v2/public/stores/{slug}/prices", async (string slug, HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (useTestStore)
            {
                if (slug != DemoPriceStore.Slug) return Results.NotFound();
                var legacy = context.RequestServices.GetRequiredService<DemoPriceStore>().Read();
                var price = legacy.Prices.Single();
                return Results.Ok(new MarketPublication(legacy.ServerTime, MarketPrices.Items.SelectMany(item =>
                    MarketPrices.Directions.Select(direction =>
                        item.Symbol == MarketPrices.Gold && direction == MarketPrices.Sell
                            ? new MarketPrice(item.Symbol, item.Name, item.Unit, direction,
                                price.Status == "STALE" ? "CHECKING" : price.Status, price.Amount,
                                price.Amount is null ? null : "BRANCH_GOLD_SELL_RULE",
                                price.Amount is null ? null : "RULE", price.ObservedAt, price.FreshUntil,
                                price.PublicationVersion, price.Amount is null ? "Has gram gözlemi gerekiyor." : null)
                            : MarketPrices.Present(item, direction, null, null, legacy.ServerTime,
                                "Sentetik gözlem veya onaylı ürün kuralı gerekiyor."))).ToArray()));
            }

            var store = context.RequestServices.GetService<PostgresPriceStore>();
            if (store is null) return ApiApplication.NotReady();
            try
            {
                var data = await store.ReadMarketAsync(slug, context.RequestAborted);
                return data is null ? Results.NotFound() : Results.Ok(data);
            }
            catch (NpgsqlException)
            {
                return ApiApplication.NotReady();
            }
        });

        var admin = app.MapGroup("/api/v1/admin/branches/{branchId:long}/market-prices").RequireAuthorization();
        admin.MapGet("", (long branchId, ClaimsPrincipal user, HttpContext context) =>
            WithStore(user, context, async (store, subject, token) =>
            {
                var data = await store.ReadMarketAsync(subject, branchId, token);
                return data is null ? Results.NotFound() : Results.Ok(data);
            }));
        admin.MapPut("/manual", (long branchId, ManualPriceChange request, ClaimsPrincipal user, HttpContext context) =>
            WithStore(user, context, async (store, subject, token) =>
                WriteResult(await store.SetManualPriceAsync(subject, branchId, request, token))));
        admin.MapPut("/selection", (long branchId, MarketSelectionChange request, ClaimsPrincipal user, HttpContext context) =>
            WithStore(user, context, async (store, subject, token) =>
                WriteResult(await store.SetSelectionAsync(subject, branchId, request, token))));
    }

    private static async Task<IResult> WithStore(ClaimsPrincipal user, HttpContext context,
        Func<PostgresPriceStore, string, CancellationToken, Task<IResult>> action)
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = user.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject)) return Results.Challenge();
        var store = context.RequestServices.GetService<PostgresPriceStore>();
        if (store is null) return ApiApplication.NotReady();

        try
        {
            return await action(store, subject, context.RequestAborted);
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private static IResult WriteResult(MarketWriteResult result) => result.Status switch
    {
        "updated" or "unchanged" => Results.Ok(result),
        "conflict" => Results.Conflict(result),
        "not_found" => Results.NotFound(),
        _ => Results.BadRequest(result)
    };
}
