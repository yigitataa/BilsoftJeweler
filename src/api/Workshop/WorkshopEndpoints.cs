using System.Globalization;
using System.Security.Claims;
using Bilsoft.Kuyumculuk.Api.Accounts;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Workshop;

internal static class WorkshopEndpoints
{
    public static void MapWorkshopEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/v1/admin/branches/{branchId:long}/workshop").RequireAuthorization();
        group.MapGet("", (long branchId, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.ListAsync(subject, branchId, cancel)));
        group.MapGet("/customers/{id:guid}", (long branchId, Guid id, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.CustomerAsync(subject, branchId, id, cancel)));
        group.MapPost("/jobs", OpenAsync);
        group.MapPost("/jobs/{id:guid}/events", ChangeAsync);
        group.MapPost("/lots/{id:guid}/dispatch", DispatchAsync);
        group.MapPost("/conversions/{id:guid}/receive", ReceiveAsync);
    }

    private static Task<IResult> OpenAsync(long branchId, OpenRequest request, HttpContext context)
    {
        var description = ReadText(request.Description, 240);
        var holder = ReadText(request.Holder, 120);
        var note = ReadText(request.Note ?? "", 240, allowEmpty: true);
        var order = request.Kind == "order";
        if (request.Kind is not ("custody" or "repair" or "order") || request.RequestId == Guid.Empty || request.CustomerId == Guid.Empty ||
            description is null || note is null || (order ? request.Holder is not null : holder is null) ||
            request.Quantity is < 1 or > 10000 || order != request.TargetDate.HasValue ||
            (order && request.PhysicalGrams is not null) ||
            !CashAmounts.TryRead(request.Amount ?? "0", allowZero: !order, out var amount) ||
            !CashAmounts.TryRead(request.Deposit ?? "0", allowZero: true, out var deposit) ||
            (request.Kind == "custody" && amount != 0) || (!order && deposit != 0) || deposit > amount ||
            !TryWeight(request.PhysicalGrams, request.MetalGrams, request.Fineness, out var physical, out var metal))
        {
            return Invalid(context);
        }
        return Run(context, (store, subject, cancel) => store.OpenAsync(subject, branchId,
            new(request.RequestId, request.Kind, request.CustomerId, description, request.Quantity,
                physical, metal, request.Fineness, request.TargetDate, amount, deposit, holder, note), cancel));
    }

    private static Task<IResult> ChangeAsync(long branchId, Guid id, ChangeRequest request, HttpContext context)
    {
        var note = ReadText(request.Note, 240);
        var holder = ReadText(request.Holder, 120);
        decimal expected = 0;
        if (request.RequestId == Guid.Empty || note is null ||
            request.Action is not ("sent" or "ready" or "collected" or "delivered" or "cancelled") ||
            (request.Holder is not null && holder is null) || (request.Action == "sent" && holder is null) ||
            (request.ExpectedCash is not null && !CashAmounts.TryRead(request.ExpectedCash, allowZero: true, out expected)))
        {
            return Invalid(context);
        }
        return Run(context, (store, subject, cancel) => store.ChangeAsync(subject, branchId, id,
            new(request.RequestId, request.Action, holder, note, request.ExpectedCash is null ? null : expected), cancel));
    }

    private static Task<IResult> DispatchAsync(long branchId, Guid id, DispatchRequest request, HttpContext context)
    {
        var holder = ReadText(request.Holder, 120);
        var note = ReadText(request.Note, 240);
        if (request.RequestId == Guid.Empty || request.Destination is not ("workshop" or "melting") || holder is null || note is null ||
            !InventoryEndpoints.TryPositiveDecimal(request.MetalGrams, 9, 3, out var weight))
        {
            return Invalid(context);
        }
        return Run(context, (store, subject, cancel) => store.DispatchAsync(subject, branchId, id,
            new(request.RequestId, request.Destination, weight, holder, note), cancel));
    }

    private static Task<IResult> ReceiveAsync(long branchId, Guid id, ReceiveRequest request, HttpContext context)
    {
        var note = ReadText(request.Note, 240);
        var lossReason = ReadText(request.LossReason, 240);
        if (request.RequestId == Guid.Empty || note is null || request.Pieces is not { Count: >= 1 and <= 50 } ||
            !CashAmounts.TryRead(request.Labor, allowZero: true, out var labor) ||
            !TryLoss(request.LossFineGrams, out var loss) ||
            (loss > 0 ? lossReason is null : request.LossReason is not null))
        {
            return Invalid(context);
        }

        List<ConversionPieceInput> pieces = [];
        foreach (var row in request.Pieces)
        {
            if (row is null || row.ProductId == Guid.Empty ||
                !InventoryEndpoints.TryPositiveDecimal(row.PhysicalGrams, 9, 3, out var physical) ||
                !InventoryEndpoints.TryPositiveDecimal(row.MetalGrams, 9, 3, out var metal) || metal > physical)
            {
                return Invalid(context);
            }
            pieces.Add(new(row.ProductId, physical, metal));
        }
        return Run(context, (store, subject, cancel) => store.ReceiveAsync(subject, branchId, id,
            new(request.RequestId, pieces, labor, loss, lossReason, note), cancel));
    }

    private static bool TryWeight(string? physicalText, string? metalText, short? fineness, out decimal? physical, out decimal? metal)
    {
        physical = null;
        metal = null;
        if (physicalText is null) return metalText is null && fineness is null;
        if (!InventoryEndpoints.TryPositiveDecimal(physicalText, 9, 3, out var weight)) return false;
        physical = weight;
        if (metalText is null) return fineness is null;
        if (!InventoryEndpoints.TryPositiveDecimal(metalText, 9, 3, out var value) || value > weight ||
            fineness is not (>= 1 and <= 1000)) return false;
        metal = value;
        return true;
    }

    private static bool TryLoss(string? input, out decimal loss)
    {
        loss = 0;
        return input is not null && (InventoryEndpoints.TryPositiveDecimal(input, 9, 6, out loss) ||
            (input.Length <= 8 && input.All(c => c is '0' or '.') &&
             decimal.TryParse(input, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out loss) && loss == 0));
    }

    private static string? ReadText(string? value, int max, bool allowEmpty = false)
    {
        var text = value?.Trim();
        return text is not null && text.Length <= max && (allowEmpty || text.Length > 0) && !text.Any(char.IsControl) ? text : null;
    }

    private static Task<IResult> Invalid(HttpContext context)
    {
        context.Response.Headers.CacheControl = "no-store";
        return Task.FromResult(Results.BadRequest(new { status = "invalid_request" }));
    }

    private static async Task<IResult> Run<T>(HttpContext context,
        Func<WorkshopStore, string, CancellationToken, Task<AccountResult<T>>> read) where T : class
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = context.User.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject)) return Results.Challenge();
        if (context.RequestServices.GetService<WorkshopStore>() is not { } store) return ApiApplication.NotReady();
        try
        {
            var result = await read(store, subject, context.RequestAborted);
            return result.Status switch
            {
                "found" or "replayed" => Results.Ok(result.Value),
                "created" => Results.Json(result.Value, statusCode: 201),
                "forbidden" => Results.StatusCode(403),
                "not_found" => Results.NotFound(),
                "invalid_request" => Results.BadRequest(new { result.Status }),
                "invalid_transition" or "request_conflict" or "cash_amount_changed" or "cash_not_open" or "cash_closed" or
                "previous_day_open" or "movement_conflict" or "insufficient_cash" or "insufficient_gold" or "conversion_exists" or
                "conversion_returned" or "gold_not_reconciled" or "receipt_conflict" => Results.Conflict(new { result.Status }),
                _ => ApiApplication.NotReady()
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private sealed record OpenRequest(Guid RequestId, string? Kind, Guid CustomerId, string? Description, int Quantity,
        string? PhysicalGrams, string? MetalGrams, short? Fineness, DateOnly? TargetDate, string? Amount, string? Deposit,
        string? Holder, string? Note);
    private sealed record ChangeRequest(Guid RequestId, string? Action, string? Holder, string? Note, string? ExpectedCash);
    private sealed record DispatchRequest(Guid RequestId, string? Destination, string? MetalGrams, string? Holder, string? Note);
    private sealed record ReceiveRequest(Guid RequestId, List<PieceRequest?>? Pieces, string? Labor, string? LossFineGrams,
        string? LossReason, string? Note);
    private sealed record PieceRequest(Guid ProductId, string? PhysicalGrams, string? MetalGrams);
}
