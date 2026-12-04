using System.Security.Claims;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Sales;

internal static class SaleEndpoints
{
    public static void MapSaleEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/v1/admin/branches/{branchId:long}/sales").RequireAuthorization();
        group.MapGet("", (long branchId, HttpContext context) =>
            UseStoreAsync(context, (store, subject, cancel) => store.ReadPermissionsAsync(subject, branchId, cancel)));
        group.MapGet("/{saleId:guid}", (long branchId, Guid saleId, HttpContext context) =>
            UseStoreAsync(context, (store, subject, cancel) => store.ReadAsync(subject, branchId, saleId, cancel)));
        group.MapPost("", SellAsync);
        group.MapPost("/{saleId:guid}/refund", (long branchId, Guid saleId, HttpContext context) =>
            UseStoreAsync(context, (store, subject, cancel) => store.RefundAsync(subject, branchId, saleId, cancel)));
    }

    private static Task<IResult> SellAsync(long branchId, SaleRequest request, HttpContext context) =>
        UseStoreAsync(context, (store, subject, cancel) =>
        {
            var barcode = InventoryEndpoints.NormalizeBarcode(request.Barcode);
            if (request.RequestId == Guid.Empty || barcode is null || request.CustomerId == Guid.Empty ||
                !CashAmounts.TryRead(request.ExpectedAmount, allowZero: false, out var amount) ||
                !CashAmounts.TryRead(request.CashAmount ?? request.ExpectedAmount, allowZero: true, out var cashAmount) ||
                cashAmount > amount || (cashAmount < amount && request.CustomerId is null))
            {
                return Task.FromResult(new SaleResult<SaleReceipt>("invalid_sale"));
            }

            return store.SellAsync(subject, branchId, new(request.RequestId, barcode, amount, request.CustomerId, cashAmount), cancel);
        });

    private static async Task<IResult> UseStoreAsync<T>(HttpContext context,
        Func<SaleStore, string, CancellationToken, Task<SaleResult<T>>> action) where T : class
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = context.User.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }
        var store = context.RequestServices.GetService<SaleStore>();
        if (store is null)
        {
            return ApiApplication.NotReady();
        }

        try
        {
            var result = await action(store, subject, context.RequestAborted);
            return result.Status switch
            {
                "created" => Results.Json(result.Value, statusCode: StatusCodes.Status201Created),
                "found" or "replayed" => Results.Ok(result.Value),
                "forbidden" => Results.StatusCode(StatusCodes.Status403Forbidden),
                "not_found" => Results.NotFound(),
                "invalid_sale" => Results.BadRequest(new { result.Status }),
                "sale_conflict" or "piece_unavailable" or "price_changed" or "already_refunded" or "exchange_sale" or
                    "cash_not_open" or "cash_closed" or "previous_day_open" or "movement_conflict" =>
                        Results.Conflict(new { result.Status }),
                _ => ApiApplication.NotReady()
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private sealed record SaleRequest(Guid RequestId, string? Barcode, string? ExpectedAmount, Guid? CustomerId, string? CashAmount);
}
