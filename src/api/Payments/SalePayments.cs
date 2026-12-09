using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Pricing;
using Npgsql;
using NpgsqlTypes;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Payments;

internal sealed partial class PaymentStore
{
    internal async Task<PaymentResult<SalePaymentQuote>> QuoteSaleAsync(NpgsqlTransaction transaction, long branchId,
        decimal total, bool hasCustomer, SalePaymentInput input, CancellationToken cancel)
    {
        PrivateMarket? market = null;
        List<PosRule>? rules = null;
        var payments = new List<PaymentLine>();
        foreach (var line in input.Lines)
        {
            switch (line.Method)
            {
                case "fx":
                    market ??= await ReadRatesAsync(transaction, branchId, cancel);
                    var rate = FindRate(market, MarketSymbol(line.Unit), MarketPrices.Buy, out var error);
                    if (rate is null)
                    {
                        return new(error);
                    }
                    var converted = RoundLira(line.Quantity * rate.Amount);
                    if (!CashAmounts.IsMovementAmount(converted))
                    {
                        return new("invalid_payment");
                    }
                    payments.Add(new(null, line.Method, line.Unit, CashAmounts.Format(line.Quantity), CashAmounts.Format(converted),
                        CashAmounts.Format(rate.Amount), rate.ObservedAt, rate.Source));
                    break;
                case "card":
                    rules ??= await ReadRulesAsync(transaction, branchId, cancel);
                    var rule = rules.SingleOrDefault(row => row.Bank == line.Bank &&
                        line.Installments >= row.MinInstallments && line.Installments <= row.MaxInstallments);
                    if (rule is null)
                    {
                        return new("pos_rule_missing");
                    }

                    var commission = RoundLira(line.Quantity * Lira(rule.Percent) / 100);
                    payments.Add(new(null, line.Method, line.Unit, CashAmounts.Format(line.Quantity), CashAmounts.Format(line.Quantity),
                        Rule: rule, Installments: line.Installments, Commission: CashAmounts.Format(commission)));
                    break;
                default:
                    payments.Add(new(null, line.Method, line.Unit, CashAmounts.Format(line.Quantity), CashAmounts.Format(line.Quantity)));
                    break;
            }
        }

        var paid = payments.Sum(payment => Lira(payment.AmountTry));
        var due = total - paid;
        var token = Fingerprint(new { Total = CashAmounts.Format(total), input.CreditApproved,
            Lines = payments.Select(line => new { line.Method, line.Unit, line.Quantity, line.AmountTry,
                line.Rate, line.RateSource, Rule = line.Rule?.Id, line.Installments }) });
        if (input.QuoteToken is not null && input.QuoteToken != token)
        {
            return new("payment_quote_changed");
        }
        if (paid > total)
        {
            return new("overpayment");
        }
        if (due > 0 && (!hasCustomer || !input.CreditApproved))
        {
            return new("credit_approval_required");
        }
        return new("found", new(CashAmounts.Format(total), CashAmounts.Format(paid), CashAmounts.Format(due), token, payments));
    }

    internal static string SaleRequestFingerprint(SalePaymentInput input) =>
        Fingerprint(new { input.QuoteToken, input.CreditApproved, input.PosApproved,
            Lines = input.Lines.Select(line => new { line.Method, line.Unit, line.Bank, line.Installments,
                Quantity = CashAmounts.Format(line.Quantity) }) });

    private static string Fingerprint<T>(T value) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(value))));

    internal async Task<PaymentResult<List<PaymentLine>>> WriteSalePaymentsAsync(NpgsqlTransaction transaction, long branchId,
        string subject, Guid saleId, Guid dayId, DateTimeOffset now, List<PaymentLine> lines, CancellationToken cancel)
    {
        var cardTotal = TotalFor(lines, "card");
        Guid? cardId = null;
        if (cardTotal > 0)
        {
            cardId = Guid.NewGuid();
            var movement = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                new(cardId.Value, CommerceCashKind.SaleCard, cardTotal, saleId.ToString()), cancel, now);
            if (movement.Status != "created")
            {
                return new(movement.Status);
            }
        }

        var saved = new List<PaymentLine>();
        foreach (var line in lines)
        {
            var id = Guid.NewGuid();
            var posResult = line.Method == "card" ? "approved" : null;
            Guid? cashId = line.Method == "cash" ? saleId : cardId;
            if (line.Method == "fx")
            {
                cashId = null;
            }
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO sales.payment (branch_id, id, sale_id, position, method, unit, quantity, amount_try,
                    rate, observed_at, rate_source, rule_id, installments, commission, pos_result, cash_movement_id, actor_subject)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
                """, branchId, id, saleId, saved.Count + 1, line.Method, line.Unit, Lira(line.Quantity), Lira(line.AmountTry),
                Optional(NpgsqlDbType.Numeric, Numeric(line.Rate)), Optional(NpgsqlDbType.TimestampTz, line.ObservedAt),
                OptionalText(line.RateSource), OptionalId(line.Rule?.Id), Optional(NpgsqlDbType.Smallint, line.Installments),
                Optional(NpgsqlDbType.Numeric, Numeric(line.Commission)), OptionalText(posResult), OptionalId(cashId), subject);
            if (line.Method == "fx")
            {
                await WriteCurrencyAsync(transaction, branchId, subject, id, dayId, "sale", line.Unit, Lira(line.Quantity),
                    Lira(line.AmountTry), StoredRate(line), now, cancel, saleId: saleId, paymentId: id);
            }
            saved.Add(line with { Id = id, MovementId = cashId ?? id, PosResult = posResult });
        }
        return new("created", saved);
    }

    internal static async Task<List<PaymentLine>> ReadSalePaymentsAsync(NpgsqlTransaction transaction, long branchId, Guid saleId,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT p.id, p.method, p.unit, p.quantity, p.amount_try, p.rate, p.observed_at, p.rate_source,
                   p.rule_id, r.bank, r.min_installments, r.max_installments, r.revision, r.percent,
                   p.installments, p.commission, p.pos_result, COALESCE(p.cash_movement_id, p.id)
            FROM sales.payment p LEFT JOIN sales.pos_rule r ON (r.branch_id, r.id) = (p.branch_id, p.rule_id)
            WHERE p.branch_id = $1 AND p.sale_id = $2 ORDER BY p.position
            """, branchId, saleId);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        var payments = new List<PaymentLine>();
        while (await reader.ReadAsync(cancel))
        {
            var rule = reader.IsDBNull(8) ? null : new PosRule(reader.GetGuid(8), reader.GetString(9),
                reader.GetInt16(10), reader.GetInt16(11), reader.GetInt32(12), CashAmounts.Format(reader.GetDecimal(13)));
            payments.Add(new(reader.GetGuid(0), reader.GetString(1), reader.GetString(2), CashAmounts.Format(reader.GetDecimal(3)),
                CashAmounts.Format(reader.GetDecimal(4)), ReadMoney(reader, 5),
                reader.IsDBNull(6) ? null : reader.GetFieldValue<DateTimeOffset>(6), ReadText(reader, 7), rule,
                reader.IsDBNull(14) ? null : reader.GetInt16(14), ReadMoney(reader, 15), ReadText(reader, 16), reader.GetGuid(17)));
        }
        return payments;
    }

    internal async Task<string> ReverseSalePaymentsAsync(NpgsqlTransaction transaction, long branchId, string subject,
        Guid saleId, Guid refundId, Guid dayId, Guid? cardId, DateTimeOffset now, List<PaymentLine> lines, CancellationToken cancel)
    {
        if (cardId is { } cardMovement)
        {
            var movement = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                new(cardMovement, CommerceCashKind.RefundCard, TotalFor(lines, "card"), saleId.ToString()), cancel, now);
            if (movement.Status != "created")
            {
                return movement.Status;
            }
        }

        foreach (var line in lines.Where(line => line.Method == "fx"))
        {
            await WriteCurrencyAsync(transaction, branchId, subject, Guid.NewGuid(), dayId, "refund", line.Unit,
                Lira(line.Quantity), Lira(line.AmountTry), StoredRate(line), now, cancel, saleId: saleId,
                paymentId: line.Id, refundId: refundId);
        }
        return "created";
    }

    internal static decimal TotalFor(List<PaymentLine> payments, string method) =>
        payments.Where(line => line.Method == method).Sum(line => Lira(line.AmountTry));

    private static decimal? Numeric(string? value) => value is null ? null : Lira(value);
    private static string? ReadMoney(NpgsqlDataReader reader, int column) =>
        reader.IsDBNull(column) ? null : CashAmounts.Format(reader.GetDecimal(column));
    private static string? ReadText(NpgsqlDataReader reader, int column) =>
        reader.IsDBNull(column) ? null : reader.GetString(column);
    private static RateValue StoredRate(PaymentLine line) =>
        new(Lira(line.Rate!), line.ObservedAt!.Value, line.RateSource!);
}

internal sealed record TenderInput(string Method, string Unit, decimal Quantity, string? Bank, short? Installments);
internal sealed record SalePaymentInput(List<TenderInput> Lines, bool CreditApproved, string? QuoteToken, bool PosApproved);
internal sealed record SalePaymentQuote(string Total, string Paid, string Due, string QuoteToken, List<PaymentLine> Payments);
internal sealed record PaymentLine(Guid? Id, string Method, string Unit, string Quantity, string AmountTry, string? Rate = null,
    DateTimeOffset? ObservedAt = null, string? RateSource = null, PosRule? Rule = null, short? Installments = null,
    string? Commission = null, string? PosResult = null, Guid? MovementId = null);
