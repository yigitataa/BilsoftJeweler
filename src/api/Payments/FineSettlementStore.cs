using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Gold;
using Bilsoft.Kuyumculuk.Api.Pricing;
using Npgsql;
using NpgsqlTypes;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Payments;

internal sealed partial class PaymentStore
{
    internal Task<PaymentResult<FineSettlement>> SettleFineAsync(string subject, long branchId, FineSettlementInput input,
        CancellationToken cancel) =>
        InBranchAsync<FineSettlement>(subject, branchId,
            access => access.CanPaySupplier && (input.LotId is null || access.CanUseGold), async (transaction, _) =>
        {
            await using (var command = Command(transaction, """
                SELECT id, party_id, source_id, amount, lot_id, amount_try, rate, observed_at, rate_source, day_id, occurred_at, actor_subject
                FROM accounts.fine_settlement WHERE branch_id = $1 AND request_id = $2
                """, branchId, input.RequestId))
            await using (var reader = await command.ExecuteReaderAsync(cancel))
            {
                if (await reader.ReadAsync(cancel))
                {
                    var previous = ReadFineSettlement(reader);
                    return reader.GetString(11) == subject && previous.PartyId == input.PartyId &&
                        previous.SourceId == input.SourceId && previous.LotId == input.LotId &&
                        previous.Amount == GoldWeighing.Fine(input.Grams) &&
                        previous.Rate == (input.ExpectedRate is { } expected ? CashAmounts.Format(expected) : null)
                        ? new("replayed", previous) : new("payment_conflict");
                }
            }

            await using var dueCommand = Command(transaction, """
                SELECT e.amount - COALESCE((SELECT sum(f.amount) FROM accounts.fine_settlement f
                    WHERE (f.branch_id, f.source_id) = (e.branch_id, e.id)), 0)
                FROM accounts.entry e JOIN accounts.party p ON (p.branch_id, p.id) = (e.branch_id, e.party_id)
                WHERE e.branch_id = $1 AND e.id = $2 AND e.party_id = $3 AND e.is_debit
                    AND e.kind = 'opening' AND e.unit = 'FINE_GRAM' AND p.kind = 'supplier'
                """, branchId, input.SourceId, input.PartyId);
            if (await dueCommand.ExecuteScalarAsync(cancel) is not decimal due)
            {
                return new("not_found");
            }
            if (due < input.Grams)
            {
                return new("amount_exceeds_due");
            }

            var id = Guid.NewGuid();
            var now = clock.UtcNow();
            RateValue? rate = null;
            decimal? amount = null;
            Guid? dayId = null, cashId = null, goldId = null;
            if (input.LotId is { } lot)
            {
                var status = await GoldStore.PaySupplierInTransactionAsync(transaction, branchId, subject, id, lot, input.Grams, now, cancel);
                if (status != "created")
                {
                    return new(status);
                }
                goldId = id;
            }
            else
            {
                var market = await ReadRatesAsync(transaction, branchId, cancel);
                now = clock.UtcNow();
                var open = await CashStore.RequireOpenDayAsync(transaction, branchId, now, cancel);
                if (open.Value is not { } day)
                {
                    return new(open.Status);
                }

                rate = FindRate(market, MarketPrices.Gold, MarketPrices.Sell, out var error);
                if (rate is null)
                {
                    return new(error);
                }
                if (rate.Amount != input.ExpectedRate)
                {
                    return new("rate_changed");
                }

                var converted = RoundLira(input.Grams * rate.Amount);
                if (!CashAmounts.IsMovementAmount(converted))
                {
                    return new("invalid_payment");
                }
                if (await CashStore.AvailableCashAsync(transaction, branchId, day.Id, cancel) < converted)
                {
                    return new("insufficient_cash");
                }
                var movement = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                    new(id, CommerceCashKind.FinePayment, converted, input.SourceId.ToString()), cancel, now);
                if (movement.Status != "created")
                {
                    return new(movement.Status);
                }
                cashId = id;
                dayId = day.Id;
                amount = converted;
            }

            await ExecuteAsync(transaction, cancel, """
                INSERT INTO accounts.fine_settlement
                    (branch_id, id, request_id, party_id, source_id, amount, lot_id, cash_movement_id, gold_movement_id,
                     rate, observed_at, rate_source, amount_try, day_id, actor_subject, occurred_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                """, branchId, id, input.RequestId, input.PartyId, input.SourceId, input.Grams, OptionalId(input.LotId),
                OptionalId(cashId), OptionalId(goldId), Optional(NpgsqlDbType.Numeric, rate?.Amount),
                Optional(NpgsqlDbType.TimestampTz, rate?.ObservedAt), OptionalText(rate?.Source), Optional(NpgsqlDbType.Numeric, amount),
                OptionalId(dayId), subject, now);
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO accounts.entry (branch_id, id, party_id, kind, unit, amount, is_debit, fine_settlement_id, actor_subject, occurred_at)
                VALUES ($1, $2, $3, 'fine_settlement', 'FINE_GRAM', $4, false, $2, $5, $6)
                """, branchId, id, input.PartyId, input.Grams, subject, now);
            return new("created", new(id, input.PartyId, input.SourceId, GoldWeighing.Fine(input.Grams), input.LotId,
                amount is { } lira ? CashAmounts.Format(lira) : null, rate is null ? null : CashAmounts.Format(rate.Amount),
                rate?.ObservedAt, rate?.Source, dayId, now));
        }, cancel);

    private static FineSettlement ReadFineSettlement(NpgsqlDataReader reader) =>
        new(reader.GetGuid(0), reader.GetGuid(1), reader.GetGuid(2), GoldWeighing.Fine(reader.GetDecimal(3)), ReadId(reader, 4),
            reader.IsDBNull(5) ? null : CashAmounts.Format(reader.GetDecimal(5)),
            reader.IsDBNull(6) ? null : CashAmounts.Format(reader.GetDecimal(6)),
            reader.IsDBNull(7) ? null : reader.GetFieldValue<DateTimeOffset>(7),
            reader.IsDBNull(8) ? null : reader.GetString(8), ReadId(reader, 9), reader.GetFieldValue<DateTimeOffset>(10));
}

internal sealed record FineSettlementInput(Guid RequestId, Guid PartyId, Guid SourceId, decimal Grams, Guid? LotId, decimal? ExpectedRate);
internal sealed record FineSettlement(Guid Id, Guid PartyId, Guid SourceId, string Amount, Guid? LotId, string? AmountTry,
    string? Rate, DateTimeOffset? ObservedAt, string? RateSource, Guid? CashDayId, DateTimeOffset OccurredAt);
