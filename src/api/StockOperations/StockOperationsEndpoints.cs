using System.Globalization;
using System.Security.Claims;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.StockOperations;

internal static class StockOperationsEndpoints
{
    public static void MapStockOperationsEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/v1/admin/branches/{branchId:long}/stock-operations").RequireAuthorization();
        group.MapGet("", (long branchId, HttpContext context) => Run(context, (store, subject, cancel) =>
            store.AccessAsync(subject, branchId, cancel)));
        group.MapGet("/counts", (long branchId, HttpContext context) => Run(context, (store, subject, cancel) =>
            store.CountsAsync(subject, branchId, cancel)));
        group.MapGet("/counts/{id:guid}", (long branchId, Guid id, HttpContext context) => Run(context, (store, subject, cancel) =>
            store.CountAsync(subject, branchId, id, cancel)));
        group.MapPost("/counts", (long branchId, RequestKey input, HttpContext context) => Run(context, (store, subject, cancel) =>
            input.RequestId != Guid.Empty ? store.StartCountAsync(subject, branchId, input.RequestId, cancel) : Invalid<CountView>()));
        group.MapPost("/counts/{id:guid}/scan", ScanAsync);
        group.MapPost("/counts/{id:guid}/finish", (long branchId, Guid id, HttpContext context) => Run(context, (store, subject, cancel) =>
            store.FinishCountAsync(subject, branchId, id, cancel)));
        group.MapPost("/counts/{id:guid}/review", ReviewAsync);
        group.MapPost("/counts/{id:guid}/apply", (long branchId, Guid id, CountReason input, HttpContext context) =>
            Run(context, (store, subject, cancel) => Clean(input.Reason, 240) is { } reason
                ? store.ApplyCountAsync(subject, branchId, id, reason, cancel) : Invalid<CountView>()));

        group.MapGet("/transfer-targets", (long branchId, HttpContext context) => Run(context, (store, subject, cancel) =>
            store.TransferTargetsAsync(subject, branchId, cancel)));
        group.MapGet("/transfers", (long branchId, HttpContext context) => Run(context, (store, subject, cancel) =>
            store.TransfersAsync(subject, branchId, cancel)));
        group.MapGet("/transfers/{source:long}/{id:guid}", (long branchId, long source, Guid id, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.TransferAsync(subject, branchId, source, id, cancel)));
        group.MapPost("/transfers", CreateTransferAsync);
        group.MapPost("/transfers/{source:long}/{id:guid}/send", (long branchId, long source, Guid id, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.MoveTransferAsync(subject, branchId, source, id, false, cancel)));
        group.MapPost("/transfers/{source:long}/{id:guid}/receive", (long branchId, long source, Guid id, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.MoveTransferAsync(subject, branchId, source, id, true, cancel)));

        group.MapPost("/opening/preview", (long branchId, OpeningFiles files, HttpContext context) => Run(context, (store, subject, cancel) =>
            files.Length <= 128_000 ? store.PreviewOpeningAsync(subject, branchId, files, cancel) : Invalid<OpeningPreview>()));
        group.MapPost("/opening/apply", (long branchId, OpeningConfirm input, HttpContext context) => Run(context, (store, subject, cancel) =>
            input.Files is { Length: <= 128_000 } files && input.Token is { Length: 64 }
                ? store.ApplyOpeningAsync(subject, branchId, files, input.Token, cancel) : Invalid<OpeningPreview>()));
    }

    private static Task<IResult> ScanAsync(long branchId, Guid id, ScanRequest input, HttpContext context) =>
        Run(context, (store, subject, cancel) => Clean(input.Barcode, 80) is { } code
            ? store.ScanCountAsync(subject, branchId, id, code.ToUpperInvariant(), cancel) : Invalid<CountScanResult>());

    private static Task<IResult> ReviewAsync(long branchId, Guid id, ReviewRequest input, HttpContext context) =>
        Run(context, (store, subject, cancel) =>
        {
            var barcode = InventoryEndpoints.NormalizeBarcode(input.Barcode);
            var reason = Clean(input.Reason, 240);
            return barcode is not null && reason is not null && input.Version is { Length: > 0 and <= 100 } &&
                input.Decision is "keep" or "missing" or "found"
                ? store.ReviewCountAsync(subject, branchId, id, new(barcode, input.Version, input.Decision, reason), cancel)
                : Invalid<CountView>();
        });

    private static Task<IResult> CreateTransferAsync(long branchId, TransferRequest input, HttpContext context) =>
        Run(context, (store, subject, cancel) =>
        {
            if (input.RequestId == Guid.Empty || input.Barcodes is not { Count: > 0 and <= 100 } ||
                !long.TryParse(input.Target, NumberStyles.None, CultureInfo.InvariantCulture, out var target) || target <= 0 || target == branchId)
                return Invalid<TransferView>();
            var codes = new SortedSet<string>(StringComparer.Ordinal);
            foreach (var value in input.Barcodes)
            {
                if (InventoryEndpoints.NormalizeBarcode(value) is not { } code || !codes.Add(code)) return Invalid<TransferView>();
            }
            return store.CreateTransferAsync(subject, branchId, target, input.RequestId, [.. codes], cancel);
        });

    private static string? Clean(string? value, int max)
    {
        var trimmed = value?.Trim();
        return trimmed is { Length: > 0 } && trimmed.Length <= max && !trimmed.Any(char.IsControl) ? trimmed : null;
    }

    private static Task<StockOpsResult<T>> Invalid<T>() where T : class => Task.FromResult(new StockOpsResult<T>("invalid_input"));

    private static async Task<IResult> Run<T>(HttpContext context,
        Func<StockOperationsStore, string, CancellationToken, Task<StockOpsResult<T>>> action) where T : class
    {
        context.Response.Headers.CacheControl = "no-store";
        if (context.User.FindFirstValue("sub") is not { Length: > 0 } subject || string.IsNullOrWhiteSpace(subject))
            return Results.Challenge();
        if (context.RequestServices.GetService<StockOperationsStore>() is not { } store) return ApiApplication.NotReady();
        try
        {
            var result = await action(store, subject, context.RequestAborted);
            return result.Status switch
            {
                "found" or "replayed" => Results.Ok(result.Value),
                "created" => Results.Json(result.Value, statusCode: 201),
                "not_found" or "piece_not_found" => Results.NotFound(new { result.Status }),
                "forbidden" or "different_business" or "wrong_transfer_branch" => Results.Json(new { result.Status }, statusCode: 403),
                "invalid_input" or "invalid_package" or "invalid_decision" => Results.BadRequest(new { result.Status, result.Value }),
                "count_already_open" or "count_changed" or "count_review_required" or "request_conflict" or "invalid_transition" or
                "piece_unavailable" or "barcode_conflict" or "product_conflict" or "preview_changed" =>
                    Results.Conflict(new { result.Status, result.Value }),
                _ => ApiApplication.NotReady()
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private sealed record RequestKey(Guid RequestId);
    private sealed record ScanRequest(string? Barcode);
    private sealed record CountReason(string? Reason);
    private sealed record ReviewRequest(string? Barcode, string? Version, string? Decision, string? Reason);
    private sealed record TransferRequest(Guid RequestId, string? Target, List<string?>? Barcodes);
    private sealed record OpeningConfirm(OpeningFiles? Files, string? Token);
}
