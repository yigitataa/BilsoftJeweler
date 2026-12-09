using System.Security.Claims;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Bilsoft.Kuyumculuk.Api.Pricing;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Payments;

internal static class PaymentEndpoints
{
    public static void MapPaymentEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/v1/admin/branches/{branchId:long}/payments").RequireAuthorization();
        group.MapGet("/currency", (long branchId, HttpContext context) =>
            UseAsync(context, (store, subject, cancel) => store.CurrencyAsync(subject, branchId, cancel)));
        group.MapPost("/currency", ExchangeAsync);
        group.MapGet("/pos-rules", (long branchId, HttpContext context) =>
            UseAsync(context, (store, subject, cancel) => store.SettingsAsync(subject, branchId, cancel)));
        group.MapPost("/pos-rules", SaveRuleAsync);
        group.MapPost("/fine-settlements", SettleFineAsync);
    }

    private static Task<IResult> ExchangeAsync(long branchId, ExchangeRequest request, HttpContext context) =>
        UseAsync(context, (store, subject, cancel) =>
            request.RequestId == Guid.Empty || request.Direction is not ("buy" or "sell") || request.Unit is not ("USD" or "EUR") ||
            !CashAmounts.TryRead(request.Quantity, allowZero: false, out var quantity) ||
            !TryRate(request.ExpectedRate, out var rate)
                ? Task.FromResult(new PaymentResult<CurrencyMovement>("invalid_payment"))
                : store.ExchangeAsync(subject, branchId, new(request.RequestId, request.Direction, request.Unit, quantity, rate), cancel));

    private static Task<IResult> SaveRuleAsync(long branchId, RuleRequest request, HttpContext context) =>
        UseAsync(context, (store, subject, cancel) =>
        {
            var bank = request.Bank?.Trim().Normalize();
            return bank is not { Length: >= 1 and <= 100 } || bank.Any(char.IsControl) ||
                request.MinInstallments is < 1 or > 36 || request.MaxInstallments < request.MinInstallments ||
                request.MaxInstallments > 36 || request.ExpectedRevision < 0 ||
                !CashAmounts.TryRead(request.Percent, allowZero: true, out var percent) || percent > 100
                    ? Task.FromResult(new PaymentResult<PosRule>("invalid_rule"))
                    : store.SaveRuleAsync(subject, branchId, new(bank, request.MinInstallments, request.MaxInstallments,
                        percent, request.ExpectedRevision), cancel);
        });

    private static Task<IResult> SettleFineAsync(long branchId, FineRequest request, HttpContext context) =>
        UseAsync(context, (store, subject, cancel) =>
        {
            decimal? rate = null;
            if (request.Method == "cash" && TryRate(request.ExpectedRate, out var expected))
            {
                rate = expected;
            }

            if (request.RequestId == Guid.Empty || request.PartyId == Guid.Empty || request.SourceId == Guid.Empty ||
                !InventoryEndpoints.TryPositiveDecimal(request.Amount, 12, 6, out var grams) ||
                !(request.Method == "cash" && request.LotId is null && rate is not null ||
                  request.Method == "gold" && request.LotId is { } lot && lot != Guid.Empty && request.ExpectedRate is null))
            {
                return Task.FromResult(new PaymentResult<FineSettlement>("invalid_payment"));
            }
            return store.SettleFineAsync(subject, branchId, new(request.RequestId, request.PartyId, request.SourceId, grams,
                request.LotId, rate), cancel);
        });

    private static bool TryRate(string? text, out decimal rate) =>
        InventoryEndpoints.TryPositiveDecimal(text, 16, 2, out rate) && MarketPrices.ValidAmount(rate);

    private static async Task<IResult> UseAsync<T>(HttpContext context,
        Func<PaymentStore, string, CancellationToken, Task<PaymentResult<T>>> action) where T : class
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = context.User.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }
        if (context.RequestServices.GetService<PaymentStore>() is not { } store)
        {
            return ApiApplication.NotReady();
        }
        try
        {
            var result = await action(store, subject, context.RequestAborted);
            return result.Status switch
            {
                "found" or "replayed" => Results.Ok(result.Value),
                "created" => Results.Json(result.Value, statusCode: StatusCodes.Status201Created),
                "invalid_payment" or "invalid_rule" => Results.BadRequest(new { result.Status }),
                "forbidden" => Results.Json(new { result.Status }, statusCode: StatusCodes.Status403Forbidden),
                "not_found" => Results.NotFound(),
                "overlapping_rule" or "rule_changed" or "payment_conflict" or "rate_stale" or "rate_unavailable" or
                "rate_changed" or "cash_not_open" or "cash_closed" or "previous_day_open" or "movement_conflict" or
                "insufficient_cash" or "insufficient_currency" or "amount_exceeds_due" or "insufficient_gold" =>
                    Results.Conflict(new { result.Status }),
                _ => ApiApplication.NotReady()
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private sealed record ExchangeRequest(Guid RequestId, string? Direction, string? Unit, string? Quantity, string? ExpectedRate);
    private sealed record RuleRequest(string? Bank, short MinInstallments, short MaxInstallments, string? Percent, int ExpectedRevision);
    private sealed record FineRequest(Guid RequestId, Guid PartyId, Guid SourceId, string? Method, string? Amount,
        Guid? LotId, string? ExpectedRate);
}
