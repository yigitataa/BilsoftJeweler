using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Pricing;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Payments;

internal sealed partial class PaymentStore
{
    private const string CurrencyColumns = """
        id, day_id, kind, unit, quantity, amount_try, rate, observed_at, rate_source, sale_id, refund_id, occurred_at, actor_subject
        """;
    internal const string SignedCurrency = "CASE WHEN kind IN ('buy', 'sale') THEN quantity ELSE -quantity END";

    internal Task<PaymentResult<CurrencySnapshot>> CurrencyAsync(string subject, long branchId, CancellationToken cancel) =>
        InBranchAsync<CurrencySnapshot>(subject, branchId, null, async (transaction, access) =>
        {
            var totals = new Dictionary<string, string> { ["USD"] = "0.00", ["EUR"] = "0.00" };
            await using (var command = Command(transaction, $"""
                SELECT unit, sum({SignedCurrency}) FROM cash.fx_movement WHERE branch_id = $1 GROUP BY unit
                """, branchId))
            await using (var reader = await command.ExecuteReaderAsync(cancel))
            {
                while (await reader.ReadAsync(cancel))
                {
                    totals[reader.GetString(0)] = CashAmounts.Format(reader.GetDecimal(1));
                }
            }

            var moves = new List<CurrencyMovement>();
            await using (var command = Command(transaction, $"""
                SELECT {CurrencyColumns} FROM cash.fx_movement WHERE branch_id = $1
                ORDER BY occurred_at DESC, id DESC LIMIT 100
                """, branchId))
            await using (var reader = await command.ExecuteReaderAsync(cancel))
            {
                while (await reader.ReadAsync(cancel))
                {
                    moves.Add(ReadCurrency(reader));
                }
            }

            var market = await ReadRatesAsync(transaction, branchId, cancel);
            var rates = market.Prices.Where(rate => rate.Symbol is MarketPrices.Dollar or MarketPrices.Euro).ToList();
            return new("found", new(access.CanExchangeCurrency, totals, moves, rates));
        }, cancel);

    internal Task<PaymentResult<CurrencyMovement>> ExchangeAsync(string subject, long branchId, CurrencyInput input,
        CancellationToken cancel) =>
        InBranchAsync<CurrencyMovement>(subject, branchId, access => access.CanExchangeCurrency, async (transaction, _) =>
        {
            await using (var command = Command(transaction, $"""
                SELECT {CurrencyColumns} FROM cash.fx_movement WHERE branch_id = $1 AND request_id = $2
                """, branchId, input.RequestId))
            await using (var reader = await command.ExecuteReaderAsync(cancel))
            {
                if (await reader.ReadAsync(cancel))
                {
                    var existing = ReadCurrency(reader);
                    return reader.GetString(12) == subject && existing.Kind == input.Direction && existing.Unit == input.Unit &&
                        existing.Quantity == CashAmounts.Format(input.Quantity) && existing.Rate == CashAmounts.Format(input.ExpectedRate)
                        ? new("replayed", existing) : new("payment_conflict");
                }
            }

            var market = await ReadRatesAsync(transaction, branchId, cancel);
            var now = clock.UtcNow();
            var open = await CashStore.RequireOpenDayAsync(transaction, branchId, now, cancel);
            if (open.Value is not { } day)
            {
                return new(open.Status);
            }

            var buy = input.Direction == "buy";
            var rate = FindRate(market, MarketSymbol(input.Unit), buy ? MarketPrices.Buy : MarketPrices.Sell, out var error);
            if (rate is null)
            {
                return new(error);
            }
            if (rate.Amount != input.ExpectedRate)
            {
                return new("rate_changed");
            }
            var amount = RoundLira(input.Quantity * rate.Amount);
            if (!CashAmounts.IsMovementAmount(amount))
            {
                return new("invalid_payment");
            }
            if (buy && await CashStore.AvailableCashAsync(transaction, branchId, day.Id, cancel) < amount)
            {
                return new("insufficient_cash");
            }
            if (!buy && await CurrencyBalanceAsync(transaction, branchId, input.Unit, cancel) < input.Quantity)
            {
                return new("insufficient_currency");
            }

            var id = Guid.NewGuid();
            var cashWrite = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                new(id, buy ? CommerceCashKind.FxBuy : CommerceCashKind.FxSell, amount, id.ToString()), cancel, now);
            if (cashWrite.Status != "created")
            {
                return new(cashWrite.Status);
            }
            await WriteCurrencyAsync(transaction, branchId, subject, id, day.Id, input.Direction, input.Unit,
                input.Quantity, amount, rate, now, cancel, requestId: input.RequestId, cashId: id);
            return new("created", new(id, day.Id, input.Direction, input.Unit, CashAmounts.Format(input.Quantity),
                CashAmounts.Format(amount), CashAmounts.Format(rate.Amount), rate.ObservedAt, rate.Source, null, null, now));
        }, cancel);

    internal static async Task<decimal> CurrencyBalanceAsync(NpgsqlTransaction transaction, long branchId,
        string unit, CancellationToken cancel)
    {
        await using var command = Command(transaction, $"""
            SELECT COALESCE(sum({SignedCurrency}), 0) FROM cash.fx_movement WHERE branch_id = $1 AND unit = $2
            """, branchId, unit);
        return (decimal)(await command.ExecuteScalarAsync(cancel))!;
    }

    private static Task WriteCurrencyAsync(NpgsqlTransaction transaction, long branchId, string subject, Guid id, Guid dayId,
        string kind, string unit, decimal quantity, decimal amount, RateValue rate, DateTimeOffset now, CancellationToken cancel,
        Guid? requestId = null, Guid? saleId = null, Guid? paymentId = null, Guid? refundId = null, Guid? cashId = null) =>
        ExecuteAsync(transaction, cancel, """
            INSERT INTO cash.fx_movement (branch_id, id, day_id, request_id, sale_id, payment_id, refund_id, cash_movement_id,
                kind, unit, quantity, amount_try, rate, observed_at, rate_source, actor_subject, occurred_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
            """, branchId, id, dayId, OptionalId(requestId), OptionalId(saleId), OptionalId(paymentId), OptionalId(refundId),
            OptionalId(cashId), kind, unit, quantity, amount, rate.Amount, rate.ObservedAt, rate.Source, subject, now);

    private static CurrencyMovement ReadCurrency(NpgsqlDataReader reader) =>
        new(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3),
            CashAmounts.Format(reader.GetDecimal(4)), CashAmounts.Format(reader.GetDecimal(5)), CashAmounts.Format(reader.GetDecimal(6)),
            reader.GetFieldValue<DateTimeOffset>(7), reader.GetString(8), ReadId(reader, 9), ReadId(reader, 10),
            reader.GetFieldValue<DateTimeOffset>(11));
}

internal sealed record CurrencyInput(Guid RequestId, string Direction, string Unit, decimal Quantity, decimal ExpectedRate);
internal sealed record CurrencyMovement(Guid Id, Guid DayId, string Kind, string Unit, string Quantity, string AmountTry,
    string Rate, DateTimeOffset ObservedAt, string RateSource, Guid? SaleId, Guid? RefundId, DateTimeOffset OccurredAt);
internal sealed record CurrencySnapshot(bool CanExchange, Dictionary<string, string> Balances, List<CurrencyMovement> Movements,
    List<MarketPrice> Rates);
