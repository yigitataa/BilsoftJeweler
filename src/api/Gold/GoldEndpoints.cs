using System.Security.Claims;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Gold;

internal static class GoldEndpoints
{
    public static void MapGoldEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/v1/admin/branches/{branchId:long}/gold").RequireAuthorization();
        group.MapGet("", (long branchId, HttpContext context) =>
            UseStoreAsync(context, (store, subject, cancel) => store.ListAsync(subject, branchId, cancel)));
        group.MapPost("/quote", QuoteAsync);
        group.MapPost("/receipts", RecordAsync);
        group.MapGet("/trades/{id:guid}", (long branchId, Guid id, HttpContext context) =>
            UseStoreAsync(context, (store, subject, cancel) => store.TradeAsync(subject, branchId, id, cancel)));
        group.MapPost("/trades/{id:guid}/reverse", ReverseAsync);
        group.MapPost("/receipts/{id:guid}/withdraw", WithdrawAsync);
    }

    private static Task<IResult> QuoteAsync(long branchId, QuoteRequest request, HttpContext context) =>
        UseStoreAsync(context, (store, subject, cancel) =>
        {
            var weight = ReadWeighing(request.Weighing);
            var barcode = InventoryEndpoints.NormalizeBarcode(request.Barcode);
            return weight is null || (request.Barcode is not null && barcode is null)
                ? Task.FromResult(new GoldResult<GoldQuote>("invalid_weighing"))
                : store.QuoteAsync(subject, branchId, weight, barcode, cancel);
        });

    private static Task<IResult> RecordAsync(long branchId, ReceiptRequest request, HttpContext context) =>
        UseStoreAsync(context, (store, subject, cancel) =>
        {
            var weight = ReadWeighing(request.Weighing);
            var barcode = InventoryEndpoints.NormalizeBarcode(request.Barcode);
            if (request.RequestId == Guid.Empty || weight is null ||
                !CashAmounts.TryRead(request.ExpectedUnitPrice, allowZero: false, out var price) ||
                request.Settlement is not ("cash" or "account" or "none"))
            {
                return Task.FromResult(new GoldResult<GoldReceipt>("invalid_weighing"));
            }

            decimal? expected = null;
            if (request.Barcode is not null)
            {
                if (barcode is null || !CashAmounts.TryRead(request.ExpectedSaleAmount, allowZero: false, out var total))
                {
                    return Task.FromResult(new GoldResult<GoldReceipt>("invalid_sale"));
                }
                expected = total;
            }
            else if (request.ExpectedSaleAmount is not null || request.Settlement != "cash")
            {
                return Task.FromResult(new GoldResult<GoldReceipt>("invalid_settlement"));
            }

            return store.RecordAsync(subject, branchId, new(request.RequestId, weight, price, barcode, expected, request.Settlement), cancel);
        });

    private static Task<IResult> ReverseAsync(long branchId, Guid id, ReverseRequest request, HttpContext context) =>
        UseStoreAsync(context, (store, subject, cancel) =>
        {
            if (request.RequestId == Guid.Empty || !request.ProductReturned ||
                !TrySignedCash(request.ExpectedCashDelta, out var expectedCash) ||
                !CashAmounts.TryRead(request.ExpectedDue, allowZero: true, out var expectedDue))
            {
                return Task.FromResult(new GoldResult<GoldMovement>("invalid_reversal"));
            }
            return store.ReverseAsync(subject, branchId, id, new(request.RequestId, expectedCash, expectedDue), cancel);
        });

    private static Task<IResult> WithdrawAsync(long branchId, Guid id, WithdrawRequest request, HttpContext context) =>
        UseStoreAsync(context, (store, subject, cancel) =>
        {
            var reason = request.Reason?.Trim();
            return request.RequestId == Guid.Empty || reason is not { Length: > 0 and <= 240 } || reason.Any(char.IsControl)
                ? Task.FromResult(new GoldResult<GoldMovement>("invalid_withdrawal"))
                : store.WithdrawAsync(subject, branchId, id, request.RequestId, reason, cancel);
        });

    private static GoldWeighing? ReadWeighing(WeighingRequest? request) =>
        request is not null && request.CustomerId != Guid.Empty && request.Fineness is >= 1 and <= 1000 &&
        InventoryEndpoints.TryPositiveDecimal(request.PhysicalGrams, 9, 3, out var physical) &&
        InventoryEndpoints.TryPositiveDecimal(request.MetalGrams, 9, 3, out var metal) && metal <= physical &&
        CashAmounts.TryRead(request.AgreedAmount, allowZero: false, out var amount)
            ? new(request.CustomerId, physical, metal, request.Fineness, amount) : null;

    private static bool TrySignedCash(string? input, out decimal amount)
    {
        var negative = input?.StartsWith('-') == true;
        if (!CashAmounts.TryRead(negative ? input![1..] : input, allowZero: true, out amount))
        {
            return false;
        }
        amount = negative ? -amount : amount;
        return true;
    }

    private static async Task<IResult> UseStoreAsync<T>(HttpContext context,
        Func<GoldStore, string, CancellationToken, Task<GoldResult<T>>> action) where T : class
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = context.User.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }
        if (context.RequestServices.GetService<GoldStore>() is not { } store)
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
                "not_found" => Results.NotFound(),
                "forbidden" => Results.StatusCode(StatusCodes.Status403Forbidden),
                "invalid_weighing" or "invalid_sale" or "invalid_settlement" or "invalid_reversal" or "invalid_withdrawal" =>
                    Results.BadRequest(new { result.Status }),
                "purchase_price_unavailable" => Results.Json(new { result.Status }, statusCode: StatusCodes.Status503ServiceUnavailable),
                "cash_not_open" or "cash_closed" or "previous_day_open" or "movement_conflict" or "receipt_conflict" or
                "purchase_price_changed" or "price_changed" or "piece_unavailable" or "scrap_unavailable" or
                "already_reversed" or "reversal_changed" => Results.Conflict(new { result.Status }),
                _ => ApiApplication.NotReady()
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private sealed record WeighingRequest(Guid CustomerId, string? PhysicalGrams, string? MetalGrams, short Fineness, string? AgreedAmount);
    private sealed record QuoteRequest(WeighingRequest? Weighing, string? Barcode);
    private sealed record ReceiptRequest(Guid RequestId, WeighingRequest? Weighing, string? ExpectedUnitPrice,
        string? Barcode, string? ExpectedSaleAmount, string? Settlement);
    private sealed record ReverseRequest(Guid RequestId, bool ProductReturned, string? ExpectedCashDelta, string? ExpectedDue);
    private sealed record WithdrawRequest(Guid RequestId, string? Reason);
}
