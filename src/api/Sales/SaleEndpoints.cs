using System.Security.Claims;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Bilsoft.Kuyumculuk.Api.Payments;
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
        group.MapPost("/payment-quote", QuoteAsync);
        group.MapPost("/{saleId:guid}/refund", (long branchId, Guid saleId, bool? posRefundApproved, HttpContext context) =>
            UseStoreAsync(context, (store, subject, cancel) =>
                store.RefundAsync(subject, branchId, saleId, posRefundApproved == true, cancel)));
    }

    private static Task<IResult> QuoteAsync(long branchId, QuoteRequest request, HttpContext context) =>
        UseStoreAsync(context, (store, subject, cancel) =>
        {
            var input = ReadPayments(request.Payments, request.CreditApproved, null, false);
            return input is null || request.CustomerId == Guid.Empty ||
                !CashAmounts.TryRead(request.Total, allowZero: false, out var total)
                ? Task.FromResult(new SaleResult<SalePaymentQuote>("invalid_payment"))
                : store.QuotePaymentsAsync(subject, branchId, total, request.CustomerId, input, cancel);
        });

    private static Task<IResult> SellAsync(long branchId, SaleRequest request, HttpContext context) =>
        UseStoreAsync(context, (store, subject, cancel) =>
        {
            var supplied = request.Lines ?? [new(request.Barcode, request.ExpectedAmount)];
            if (request.RequestId == Guid.Empty || request.CustomerId == Guid.Empty || supplied.Length is < 1 or > 100 ||
                (request.Lines is not null && (request.Barcode is not null || request.ExpectedAmount is not null)))
            {
                return Task.FromResult(new SaleResult<SaleReceipt>("invalid_sale"));
            }

            var lines = new Dictionary<string, decimal>(StringComparer.Ordinal);
            foreach (var row in supplied)
            {
                var barcode = InventoryEndpoints.NormalizeBarcode(row?.Barcode);
                if (barcode is null || !CashAmounts.TryRead(row?.ExpectedAmount, allowZero: false, out var amount))
                {
                    return Task.FromResult(new SaleResult<SaleReceipt>("invalid_sale"));
                }
                if (!lines.TryAdd(barcode, amount))
                {
                    return Task.FromResult(new SaleResult<SaleReceipt>("duplicate_barcode"));
                }
            }
            var total = lines.Values.Sum();
            if (!CashAmounts.IsMovementAmount(total))
            {
                return Task.FromResult(new SaleResult<SaleReceipt>("invalid_sale"));
            }
            if (request.Payments is not null)
            {
                var input = ReadPayments(request.Payments, request.CreditApproved, request.QuoteToken, request.PosApproved);
                if (input is null || request.CashAmount is not null ||
                    request.QuoteToken is not { Length: 64 } || !request.QuoteToken.All(Uri.IsHexDigit))
                {
                    return Task.FromResult(new SaleResult<SaleReceipt>("invalid_payment"));
                }
                if (input.Lines.Any(line => line.Method == "card") && !input.PosApproved)
                {
                    return Task.FromResult(new SaleResult<SaleReceipt>("pos_approval_required"));
                }
                return store.SellAsync(subject, branchId, new(request.RequestId, lines, request.CustomerId, 0, input), cancel);
            }
            if (!CashAmounts.TryRead(request.CashAmount ?? CashAmounts.Format(total), allowZero: true, out var cashAmount) ||
                cashAmount > total || (cashAmount < total && request.CustomerId is null))
            {
                return Task.FromResult(new SaleResult<SaleReceipt>("invalid_sale"));
            }

            return store.SellAsync(subject, branchId, new(request.RequestId, lines, request.CustomerId, cashAmount), cancel);
        });

    private static SalePaymentInput? ReadPayments(TenderRequest?[]? supplied, bool credit, string? token, bool pos)
    {
        if (supplied is null || supplied.Length > 30)
        {
            return null;
        }
        var lines = new List<TenderInput>(supplied.Length);
        foreach (var line in supplied)
        {
            if (line is null || !CashAmounts.TryRead(line.Quantity, allowZero: false, out var amount))
            {
                return null;
            }
            var bank = line.Bank?.Trim().Normalize();
            var valid = line.Method switch
            {
                "fx" => line.Unit is "USD" or "EUR" && bank is null && line.Installments is null,
                "cash" => line.Unit == "TRY" && bank is null && line.Installments is null,
                "card" => line.Unit == "TRY" && bank is { Length: >= 1 and <= 100 } &&
                    !bank.Any(char.IsControl) && line.Installments is >= 1 and <= 36,
                _ => false
            };
            if (!valid)
            {
                return null;
            }
            lines.Add(new(line.Method!, line.Unit!, amount, bank, line.Installments));
        }
        return new(lines, credit, token, pos);
    }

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
                "invalid_sale" or "duplicate_barcode" or "invalid_payment" => Results.BadRequest(new { result.Status }),
                "sale_conflict" or "piece_unavailable" or "price_changed" or "already_refunded" or "exchange_sale" or
                    "cash_not_open" or "cash_closed" or "previous_day_open" or "movement_conflict" or "rate_stale" or "rate_unavailable" or
                    "overpayment" or "credit_approval_required" or "pos_rule_missing" or "payment_quote_changed" or
                    "pos_approval_required" or "pos_refund_required" or "insufficient_cash" or "insufficient_currency" =>
                        Results.Conflict(new { result.Status }),
                _ => ApiApplication.NotReady()
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private sealed record SaleRequest(Guid RequestId, string? Barcode, string? ExpectedAmount, Guid? CustomerId,
        string? CashAmount, SaleLineRequest?[]? Lines, TenderRequest?[]? Payments,
        bool CreditApproved, string? QuoteToken, bool PosApproved);
    private sealed record QuoteRequest(string? Total, Guid? CustomerId, TenderRequest?[]? Payments, bool CreditApproved);
    private sealed record TenderRequest(string? Method, string? Unit, string? Quantity, string? Bank, short? Installments);
    private sealed record SaleLineRequest(string? Barcode, string? ExpectedAmount);
}
