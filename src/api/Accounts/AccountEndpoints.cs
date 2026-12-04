using System.Security.Claims;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Accounts;

internal static class AccountEndpoints
{
    public static void MapAccountEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/v1/admin/branches/{branchId:long}/accounts").RequireAuthorization();
        group.MapGet("", (long branchId, HttpContext context) =>
            UseStoreAsync(context, (store, subject, cancel) => store.ListAsync(subject, branchId, cancel)));
        group.MapGet("/parties/{partyId:guid}", (long branchId, Guid partyId, HttpContext context) =>
            UseStoreAsync(context, (store, subject, cancel) => store.StatementAsync(subject, branchId, partyId, cancel)));
        group.MapPost("/parties", CreatePartyAsync);
        group.MapPost("/parties/{partyId:guid}/opening", OpenAsync);
        group.MapPost("/purchases", PurchaseAsync);
        group.MapPost("/purchases/{sourceId:guid}/payments", (long branchId, Guid sourceId, SettlementRequest request, HttpContext context) =>
            SettleAsync(branchId, sourceId, request, context, collection: false));
        group.MapPost("/sales/{sourceId:guid}/collections", (long branchId, Guid sourceId, SettlementRequest request, HttpContext context) =>
            SettleAsync(branchId, sourceId, request, context, collection: true));
    }

    private static Task<IResult> CreatePartyAsync(long branchId, PartyRequest request, HttpContext context) =>
        UseStoreAsync(context, (store, subject, cancel) =>
        {
            var name = request.Name?.Trim();
            return request.RequestId == Guid.Empty || request.Kind is not ("customer" or "supplier") ||
                   name is not { Length: > 0 and <= 120 } || name.Any(char.IsControl)
                ? Task.FromResult(new AccountResult<AccountParty>("invalid_account"))
                : store.CreatePartyAsync(subject, branchId, new(request.RequestId, request.Kind, name), cancel);
        });

    private static Task<IResult> OpenAsync(long branchId, Guid partyId, OpeningRequest request, HttpContext context) =>
        UseStoreAsync(context, (store, subject, cancel) =>
        {
            decimal amount = 0;
            var validAmount = request.Unit switch
            {
                "TRY" => CashAmounts.TryRead(request.Amount, allowZero: false, out amount),
                "FINE_GRAM" => InventoryEndpoints.TryPositiveDecimal(request.Amount, 12, 6, out amount),
                _ => false
            };

            return request.RequestId == Guid.Empty || request.Direction is not ("debit" or "credit") || !validAmount
                ? Task.FromResult(new AccountResult<OpeningReceipt>("invalid_opening"))
                : store.OpenAsync(subject, branchId, partyId, new(request.RequestId, request.Unit!, amount, request.Direction == "debit"), cancel);
        });

    private static Task<IResult> PurchaseAsync(long branchId, PurchaseRequest request, HttpContext context) =>
        UseStoreAsync(context, (store, subject, cancel) =>
            request.RequestId == Guid.Empty || request.SupplierId == Guid.Empty || request.ProductId == Guid.Empty ||
            !InventoryEndpoints.TryPositiveDecimal(request.PhysicalGrams, 9, 3, out var physical) ||
            !InventoryEndpoints.TryPositiveDecimal(request.MetalGrams, 9, 3, out var metal) || metal > physical ||
            !CashAmounts.TryRead(request.Cost, allowZero: false, out var cost) ||
            !CashAmounts.TryRead(request.CashAmount, allowZero: true, out var cashAmount) || cashAmount > cost
                ? Task.FromResult(new AccountResult<PurchaseReceipt>("invalid_purchase"))
                : store.PurchaseAsync(subject, branchId, new(request.RequestId, request.SupplierId, request.ProductId,
                    physical, metal, cost, cashAmount), cancel));

    private static Task<IResult> SettleAsync(long branchId, Guid sourceId, SettlementRequest request, HttpContext context, bool collection) =>
        UseStoreAsync(context, (store, subject, cancel) =>
            request.RequestId == Guid.Empty || !CashAmounts.TryRead(request.Amount, allowZero: false, out var amount)
                ? Task.FromResult(new AccountResult<SettlementReceipt>("invalid_settlement"))
                : store.SettleAsync(subject, branchId, sourceId, collection, request.RequestId, amount, cancel));

    private static async Task<IResult> UseStoreAsync<T>(HttpContext context,
        Func<AccountStore, string, CancellationToken, Task<AccountResult<T>>> action) where T : class
    {
        context.Response.Headers.CacheControl = "no-store";
        if (context.User.FindFirstValue("sub") is not { Length: > 0 } subject || string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }
        if (context.RequestServices.GetService<AccountStore>() is not { } store)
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
                "invalid_account" or "invalid_opening" or "invalid_purchase" or "invalid_settlement" =>
                    Results.BadRequest(new { result.Status }),
                "account_conflict" or "opening_conflict" or "purchase_conflict" or "receipt_conflict" or
                    "settlement_conflict" or "amount_exceeds_due" or "cash_not_open" or "cash_closed" or
                    "previous_day_open" or "movement_conflict" => Results.Conflict(new { result.Status }),
                _ => ApiApplication.NotReady()
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private sealed record PartyRequest(Guid RequestId, string? Kind, string? Name);
    private sealed record OpeningRequest(Guid RequestId, string? Unit, string? Direction, string? Amount);
    private sealed record PurchaseRequest(Guid RequestId, Guid SupplierId, Guid ProductId, string? PhysicalGrams,
        string? MetalGrams, string? Cost, string? CashAmount);
    private sealed record SettlementRequest(Guid RequestId, string? Amount);
}
