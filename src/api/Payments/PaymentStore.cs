using System.Data;
using System.Globalization;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Pricing;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Payments;

internal sealed partial class PaymentStore(NpgsqlDataSource dataSource, CashStore cash, CashClock clock,
    PostgresPriceStore prices)
{
    internal Task<PaymentResult<PaymentSettings>> SettingsAsync(string subject, long branchId, CancellationToken cancel) =>
        InBranchAsync<PaymentSettings>(subject, branchId, null, async (transaction, access) =>
            new("found", new(access.CanManagePos, await ReadRulesAsync(transaction, branchId, cancel))), cancel);

    internal Task<PaymentResult<PosRule>> SaveRuleAsync(string subject, long branchId, RuleInput input, CancellationToken cancel) =>
        InBranchAsync<PosRule>(subject, branchId, access => access.CanManagePos, async (transaction, _) =>
        {
            var rules = await ReadRulesAsync(transaction, branchId, cancel);
            var overlapping = rules.Where(rule => rule.Bank == input.Bank &&
                rule.MinInstallments <= input.MaxInstallments && rule.MaxInstallments >= input.MinInstallments).ToArray();
            var existing = overlapping.SingleOrDefault(rule =>
                rule.MinInstallments == input.MinInstallments && rule.MaxInstallments == input.MaxInstallments);
            if (overlapping.Length > (existing is null ? 0 : 1))
            {
                return new("overlapping_rule");
            }
            if (existing?.Percent == CashAmounts.Format(input.Percent))
            {
                return new("replayed", existing);
            }
            if ((existing?.Revision ?? 0) != input.ExpectedRevision)
            {
                return new("rule_changed");
            }

            var id = Guid.NewGuid();
            var revision = (existing?.Revision ?? 0) + 1;
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO sales.pos_rule (branch_id, id, bank, min_installments, max_installments, revision, percent, actor_subject)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                """, branchId, id, input.Bank, input.MinInstallments, input.MaxInstallments, revision, input.Percent, subject);
            return new("created", new(id, input.Bank, input.MinInstallments, input.MaxInstallments, revision,
                CashAmounts.Format(input.Percent)));
        }, cancel);

    internal async Task<List<PosRule>> ReadRulesAsync(NpgsqlTransaction transaction, long branchId, CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT DISTINCT ON (bank, min_installments, max_installments)
                id, bank, min_installments, max_installments, revision, percent
            FROM sales.pos_rule WHERE branch_id = $1
            ORDER BY bank, min_installments, max_installments, revision DESC
            """, branchId);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        var rules = new List<PosRule>();
        while (await reader.ReadAsync(cancel))
        {
            rules.Add(new(reader.GetGuid(0), reader.GetString(1), reader.GetInt16(2), reader.GetInt16(3),
                reader.GetInt32(4), CashAmounts.Format(reader.GetDecimal(5))));
        }
        return rules;
    }

    private async Task<PaymentResult<T>> InBranchAsync<T>(string subject, long branchId, Func<PaymentAccess, bool>? canWrite,
        Func<NpgsqlTransaction, PaymentAccess, Task<PaymentResult<T>>> work, CancellationToken cancel) where T : class
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(
            canWrite is null ? IsolationLevel.RepeatableRead : IsolationLevel.ReadCommitted, cancel);
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, branchId, cancel);
        PaymentAccess access;
        await using (var command = Command(transaction, """
            SELECT can_write_cash_movement, can_manage_purchases, can_manage_gold, access_admin.manages_branch(branch_id)
            FROM pricing.branch_membership WHERE subject = $1 AND branch_id = $2
            """, subject, branchId))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            if (!await reader.ReadAsync(cancel))
            {
                return new("not_found");
            }
            access = new(reader.GetBoolean(0), reader.GetBoolean(1), reader.GetBoolean(2), reader.GetBoolean(3));
        }

        if (canWrite is not null)
        {
            if (!canWrite(access))
            {
                return new("forbidden");
            }
            await CashStore.LockBranchAsync(transaction, branchId, cancel);
        }

        var result = await work(transaction, access);
        if (result.Status == "created")
        {
            await transaction.CommitAsync(cancel);
        }
        return result;
    }

    private async Task<PrivateMarket> ReadRatesAsync(NpgsqlTransaction transaction, long branchId, CancellationToken cancel)
    {
        // Commerce holds the cash lock first. Pricing writers use only the positive branch key.
        if (transaction.IsolationLevel == IsolationLevel.ReadCommitted)
        {
            await ExecuteAsync(transaction, cancel, "SELECT pg_advisory_xact_lock_shared($1)", branchId);
        }
        return await prices.ReadMarketAsync(transaction, branchId, cancel);
    }

    private static string MarketSymbol(string unit) => unit == "USD" ? MarketPrices.Dollar : MarketPrices.Euro;

    internal static RateValue? FindRate(PrivateMarket market, string symbol, string direction, out string error)
    {
        var price = market.Prices.Single(row => row.Symbol == symbol && row.Direction == direction);
        error = price.Status is "STALE" or "WAITING" or "CHECKING" ? "rate_stale" : "rate_unavailable";
        return price.Status == "FRESH" && price.ObservedAt is { } time && price.Source is { } source &&
            decimal.TryParse(price.Amount, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var rate) &&
            MarketPrices.ValidAmount(rate) ? new(rate, time, source) : null;
    }

    internal static decimal Lira(string text) => decimal.Parse(text, CultureInfo.InvariantCulture);
    private static decimal RoundLira(decimal value) => decimal.Round(value, 2, MidpointRounding.AwayFromZero);
    private static NpgsqlParameter Optional<T>(NpgsqlTypes.NpgsqlDbType type, T? value) where T : struct =>
        new NpgsqlParameter<T?> { NpgsqlDbType = type, TypedValue = value };
    private static NpgsqlParameter OptionalText(string? value) =>
        new NpgsqlParameter<string?> { NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Text, TypedValue = value };
    private static Guid? ReadId(NpgsqlDataReader reader, int column) => reader.IsDBNull(column) ? null : reader.GetGuid(column);

    private sealed record PaymentAccess(bool CanExchangeCurrency, bool CanPaySupplier, bool CanUseGold, bool CanManagePos);
    internal sealed record RateValue(decimal Amount, DateTimeOffset ObservedAt, string Source);
}

internal sealed record PaymentResult<T>(string Status, T? Value = null) where T : class;
internal sealed record RuleInput(string Bank, short MinInstallments, short MaxInstallments, decimal Percent, int ExpectedRevision);
internal sealed record PosRule(Guid Id, string Bank, short MinInstallments, short MaxInstallments, int Revision, string Percent);
internal sealed record PaymentSettings(bool CanManagePos, List<PosRule> Rules);
