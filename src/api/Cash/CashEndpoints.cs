using System.Security.Claims;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Cash;

internal static class CashEndpoints
{
    public static void MapCashEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/v1/admin/branches/{branchId:long}/cash").RequireAuthorization();
        group.MapGet("", ReadAsync);
        group.MapGet("/{dayId:guid}", (long branchId, Guid dayId, HttpContext context) =>
            UseStoreAsync(context, async (store, subject, cancel) =>
                await store.ReadAsync(subject, branchId, cancel, dayId) is { } snapshot
                    ? Results.Ok(snapshot) : Results.NotFound()));
        group.MapPost("/open", OpenAsync);
        group.MapPost("/{dayId:guid}/reopen", ReopenAsync);
        group.MapPost("/{dayId:guid}/movements", MoveAsync);
        group.MapPost("/{dayId:guid}/close", CloseAsync);
    }

    private static Task<IResult> ReadAsync(long branchId, HttpContext context) =>
        UseStoreAsync(context, async (store, subject, cancel) =>
            await store.ReadAsync(subject, branchId, cancel) is { } snapshot
                ? Results.Ok(snapshot) : Results.NotFound());

    private static Task<IResult> OpenAsync(long branchId, OpenRequest request, HttpContext context) =>
        UseStoreAsync(context, async (store, subject, cancel) =>
        {
            if (!CashAmounts.TryRead(request.OpeningAmount, allowZero: true, out var opening))
            {
                return Results.BadRequest(new { status = "invalid_opening" });
            }
            return Result(await store.OpenAsync(subject, branchId, opening, cancel));
        });

    private static Task<IResult> MoveAsync(long branchId, Guid dayId, MovementRequest request, HttpContext context) =>
        UseStoreAsync(context, async (store, subject, cancel) =>
        {
            var reason = request.Reason?.Trim();
            var reference = request.Reference?.Trim();
            if (request.RequestId == Guid.Empty || request.Kind is not ("cash_in" or "cash_out" or "expense" or "card_in") ||
                !CashAmounts.TryRead(request.Amount, allowZero: false, out var amount) ||
                reason is not { Length: > 0 and <= 240 } || reason.Any(char.IsControl) ||
                reference is { Length: > 80 } || (reference is not null && reference.Any(char.IsControl)))
            {
                return Results.BadRequest(new { status = "invalid_movement" });
            }

            return Result(await store.MoveAsync(subject, branchId, dayId,
                new(request.RequestId, request.Kind, amount, reason,
                    !string.IsNullOrEmpty(reference) ? reference : $"manual:{request.RequestId:D}"), cancel));
        });

    private static Task<IResult> ReopenAsync(long branchId, Guid dayId, ReopenRequest request, HttpContext context) =>
        UseStoreAsync(context, async (store, subject, cancel) =>
            request.ReopenCount is >= 0 and < int.MaxValue
                ? Result(await store.ReopenAsync(subject, branchId, dayId, request.ReopenCount.Value, cancel))
                : Results.BadRequest(new { status = "invalid_reopen" }));

    private static Task<IResult> CloseAsync(long branchId, Guid dayId, CloseRequest request, HttpContext context) =>
        UseStoreAsync(context, async (store, subject, cancel) =>
        {
            if (request.ReopenCount is < 0 || !CashAmounts.TryReadCount(request.CountedCash, out var counted) ||
                request.Confirmation is { } confirmation && (confirmation.Length != 64 || !confirmation.All(Uri.IsHexDigit)))
            {
                return Results.BadRequest(new { status = "invalid_count" });
            }
            return Result(await store.CloseAsync(subject, branchId, dayId, counted, request.ReopenCount ?? 0, request.Confirmation, cancel));
        });

    private static async Task<IResult> UseStoreAsync(HttpContext context,
        Func<CashStore, string, CancellationToken, Task<IResult>> action)
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = context.User.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }

        var store = context.RequestServices.GetService<CashStore>();
        if (store is null)
        {
            return ApiApplication.NotReady();
        }

        try
        {
            return await action(store, subject, context.RequestAborted);
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private static IResult Result<T>(CashResult<T> result) where T : class => result.Status switch
    {
        "created" => Results.Json(result.Value, statusCode: StatusCodes.Status201Created),
        "replayed" or "closed" or "reopened" => Results.Ok(result.Value),
        "forbidden" => Results.StatusCode(StatusCodes.Status403Forbidden),
        "not_found" => Results.NotFound(),
        "count_mismatch" => Results.Conflict(new { result.Status, result.BusinessDate, result.Reconciliation, result.Confirmation }),
        "day_already_exists" or "previous_day_open" or "cash_closed" or "movement_conflict" or
            "cash_changed" or "reopen_day_mismatch" =>
            Results.Conflict(new { result.Status, result.BusinessDate, result.Reconciliation }),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    private sealed record OpenRequest(string? OpeningAmount);
    private sealed record MovementRequest(Guid RequestId, string? Kind, string? Amount, string? Reason, string? Reference);
    private sealed record ReopenRequest(int? ReopenCount);
    private sealed record CloseRequest(string? CountedCash, int? ReopenCount, string? Confirmation);
}
