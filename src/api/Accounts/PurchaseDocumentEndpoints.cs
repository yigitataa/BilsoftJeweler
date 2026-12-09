using System.Security.Claims;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Accounts;

internal static class PurchaseDocumentEndpoints
{
    public static void MapPurchaseDocumentEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/v1/admin/branches/{branchId:long}/accounts/purchase-documents").RequireAuthorization();
        group.MapGet("", (long branchId, HttpContext context) =>
            UseAsync(context, (store, subject, cancel) => store.ListAsync(subject, branchId, cancel)));
        group.MapGet("/{id:guid}", (long branchId, Guid id, HttpContext context) =>
            UseAsync(context, (store, subject, cancel) => store.ReadAsync(subject, branchId, id, cancel)));
        group.MapPost("", SaveAsync);
        group.MapPost("/{id:guid}/{action:regex(^(approve|receive|cancel)$)}", (long branchId, Guid id, string action,
            TransitionRequest request, HttpContext context) =>
            UseAsync(context, (store, subject, cancel) => request.Revision < 1
                ? Task.FromResult(new AccountResult<PurchaseDocument>("invalid_document"))
                : store.TransitionAsync(subject, branchId, id, request.Revision, action, cancel)));
        group.MapPost("/{id:guid}/lines/{lineId:guid}/return", (long branchId, Guid id, Guid lineId, HttpContext context) =>
            UseAsync(context, (store, subject, cancel) => store.ReturnAsync(subject, branchId, id, lineId, cancel)));
    }

    private static Task<IResult> SaveAsync(long branchId, DraftRequest request, HttpContext context) =>
        UseAsync(context, (store, subject, cancel) =>
        {
            if (request.Id == Guid.Empty || request.SupplierId == Guid.Empty || request.Revision < 0 ||
                request.Lines is null || request.Lines.Length > 100 ||
                !CashAmounts.TryRead(request.CashAmount, allowZero: true, out var cashAmount))
            {
                return Task.FromResult(new AccountResult<PurchaseDocument>("invalid_document"));
            }
            var lines = new List<DocumentDraftLine>();
            foreach (var line in request.Lines)
            {
                if (line is null || line.ProductId == Guid.Empty ||
                    !InventoryEndpoints.TryPositiveDecimal(line.PhysicalGrams, 9, 3, out var physical) ||
                    !InventoryEndpoints.TryPositiveDecimal(line.MetalGrams, 9, 3, out var metal) || metal > physical ||
                    !CashAmounts.TryRead(line.Cost, allowZero: false, out var cost))
                {
                    return Task.FromResult(new AccountResult<PurchaseDocument>("invalid_document"));
                }
                lines.Add(new(line.ProductId, physical, metal, cost));
            }
            var total = lines.Sum(line => line.Cost);
            return total > 999999999999.99m || cashAmount > total
                ? Task.FromResult(new AccountResult<PurchaseDocument>("invalid_document"))
                : store.SaveAsync(subject, branchId, new(request.Id, request.Revision, request.SupplierId, cashAmount, lines), cancel);
        });

    private static async Task<IResult> UseAsync<T>(HttpContext context,
        Func<PurchaseDocumentStore, string, CancellationToken, Task<AccountResult<T>>> action) where T : class
    {
        context.Response.Headers.CacheControl = "no-store";
        if (context.User.FindFirstValue("sub") is not { } subject || string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }
        if (context.RequestServices.GetService<PurchaseDocumentStore>() is not { } store)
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
                "invalid_document" => Results.BadRequest(new { result.Status }),
                "document_conflict" or "piece_unavailable" or "purchase_conflict" or "receipt_conflict" or
                    "cash_closed" or "cash_not_open" or "previous_day_open" or "movement_conflict" =>
                        Results.Conflict(new { result.Status }),
                _ => ApiApplication.NotReady(),
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private sealed record TransitionRequest(int Revision);
    private sealed record DraftRequest(Guid Id, int Revision, Guid SupplierId, string? CashAmount, DraftLine?[]? Lines);
    private sealed record DraftLine(Guid ProductId, string? PhysicalGrams, string? MetalGrams, string? Cost);
}
