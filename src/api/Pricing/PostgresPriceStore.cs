using System.Data;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal sealed class PostgresPriceStore(NpgsqlDataSource dataSource, TimeProvider clock)
{
    public async Task<bool> IsReadyAsync(CancellationToken cancellationToken)
    {
        await using var command = dataSource.CreateCommand("""
            SELECT NOT current_setting('transaction_read_only')::boolean
                AND has_schema_privilege('pricing', 'USAGE')
                AND has_table_privilege('pricing.branch', 'SELECT')
                AND has_table_privilege('pricing.rate_snapshot', 'SELECT')
                AND has_table_privilege('pricing.rate_snapshot', 'INSERT')
                AND has_table_privilege('pricing.price_rule', 'SELECT')
                AND has_table_privilege('pricing.price_rule', 'INSERT')
                AND has_table_privilege('pricing.current_publication', 'SELECT')
                AND has_table_privilege('pricing.current_publication', 'INSERT')
                AND has_table_privilege('pricing.current_publication', 'UPDATE')
                AND has_table_privilege('pricing.rule_audit', 'INSERT')
            """);
        return await command.ExecuteScalarAsync(cancellationToken) is true;
    }

    public async Task<PriceResponse?> ReadAsync(string slug, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using var branch = Command(transaction, "SELECT id FROM pricing.branch WHERE slug = $1", slug);
        if (await branch.ExecuteScalarAsync(cancellationToken) is not long branchId)
        {
            return null;
        }

        await SetBranchScopeAsync(transaction, branchId, cancellationToken);
        await using var command = Command(transaction, """
            SELECT p.amount, p.version, s.observed_at, s.received_at
            FROM pricing.current_publication p
            JOIN pricing.rate_snapshot s ON (s.branch_id, s.observed_at) = (p.branch_id, p.snapshot_observed_at)
            WHERE p.branch_id = $1
            """, branchId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var publication = await reader.ReadAsync(cancellationToken)
            ? new PricePublication(reader.GetDecimal(0), reader.GetInt64(1),
                reader.GetFieldValue<DateTimeOffset>(2), reader.GetFieldValue<DateTimeOffset>(3))
            : null;
        return PricePresentation.Build(clock.GetUtcNow(), publication);
    }

    public async Task<PricingResult> ChangeRuleAsync(
        Guid businessId, long branchId, long expectedVersion, decimal spread, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        if (!await LockBranchAsync(transaction, businessId, branchId, cancellationToken))
        {
            return new("not_found");
        }

        var state = await ReadWriteStateAsync(transaction, branchId, cancellationToken);
        if (state is null)
        {
            return new("rule_missing");
        }

        if (state.RuleVersion != expectedVersion)
        {
            return new("conflict", state.RuleVersion, state.PublicationVersion);
        }

        if (state.Spread == spread)
        {
            return new("unchanged", state.RuleVersion, state.PublicationVersion);
        }

        var now = clock.GetUtcNow();
        if (state.PublicationVersion is not { } previousPublicationVersion ||
            state.ObservedAt is not { } observedAt || now < observedAt ||
            now >= observedAt + PricePresentation.Freshness)
        {
            return new("no_fresh_rate", state.RuleVersion, state.PublicationVersion);
        }

        if (state.RawAmount is not { } rawAmount || PriceCalculator.Calculate(rawAmount, PriceCalculator.Unit, spread) is not { } amount)
        {
            return new("invalid_price", state.RuleVersion, state.PublicationVersion);
        }

        var ruleVersion = checked(state.RuleVersion + 1);
        var publicationVersion = checked(previousPublicationVersion + 1);
        await ExecuteAsync(transaction, cancellationToken, """
            INSERT INTO pricing.price_rule (branch_id, version, spread) VALUES ($1, $2, $3)
            """, branchId, ruleVersion, spread);
        await WritePublicationAsync(transaction, branchId, publicationVersion, ruleVersion, observedAt, amount, cancellationToken);
        await ExecuteAsync(transaction, cancellationToken, """
            INSERT INTO pricing.rule_audit (branch_id, previous_rule_version, rule_version, publication_version)
            VALUES ($1, $2, $3, $4)
            """, branchId, expectedVersion, ruleVersion, publicationVersion);
        await transaction.CommitAsync(cancellationToken);
        return new("updated", ruleVersion, publicationVersion);
    }

    public async Task<PricingResult> PublishRateAsync(
        Guid businessId, long branchId, decimal rawAmount, DateTimeOffset observedAt, CancellationToken cancellationToken)
    {
        observedAt = ToPostgresTimestamp(observedAt);
        var receivedAt = ToPostgresTimestamp(clock.GetUtcNow());
        if (observedAt == DateTimeOffset.MinValue || observedAt > receivedAt ||
            observedAt > DateTimeOffset.MaxValue - PricePresentation.Freshness)
        {
            return new("invalid_rate");
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        if (!await LockBranchAsync(transaction, businessId, branchId, cancellationToken))
        {
            return new("not_found");
        }

        var state = await ReadWriteStateAsync(transaction, branchId, cancellationToken);
        if (state is null)
        {
            return new("rule_missing");
        }

        if (observedAt <= state.ObservedAt ||
            PriceCalculator.Calculate(rawAmount, PriceCalculator.Unit, state.Spread) is not { } amount)
        {
            return new("invalid_rate", state.RuleVersion, state.PublicationVersion);
        }

        var publicationVersion = checked((state.PublicationVersion ?? 0) + 1);
        await ExecuteAsync(transaction, cancellationToken, """
            INSERT INTO pricing.rate_snapshot (branch_id, observed_at, received_at, raw_amount)
            VALUES ($1, $2, $3, $4)
            """, branchId, observedAt, receivedAt, rawAmount);
        await WritePublicationAsync(transaction, branchId, publicationVersion, state.RuleVersion, observedAt, amount, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return new("published", state.RuleVersion, publicationVersion);
    }

    private static DateTimeOffset ToPostgresTimestamp(DateTimeOffset time) =>
        new(time.UtcTicks - time.UtcTicks % 10, TimeSpan.Zero);

    private static async Task<bool> LockBranchAsync(
        NpgsqlTransaction transaction, Guid businessId, long branchId, CancellationToken cancellationToken)
    {
        await using var branch = Command(transaction,
            "SELECT id FROM pricing.branch WHERE business_id = $1 AND id = $2", businessId, branchId);
        if (await branch.ExecuteScalarAsync(cancellationToken) is null)
        {
            return false;
        }

        await ExecuteAsync(transaction, cancellationToken, "SELECT pg_advisory_xact_lock($1)", branchId);
        await SetBranchScopeAsync(transaction, branchId, cancellationToken);
        return true;
    }

    private static Task SetBranchScopeAsync(NpgsqlTransaction transaction, long branchId, CancellationToken cancellationToken) =>
        ExecuteAsync(transaction, cancellationToken, "SELECT set_config('pricing.branch_id', $1::bigint::text, true)", branchId);

    private static async Task<WriteState?> ReadWriteStateAsync(
        NpgsqlTransaction transaction, long branchId, CancellationToken cancellationToken)
    {
        await using var command = Command(transaction, """
            SELECT r.version, r.spread, p.version, s.observed_at, s.raw_amount
            FROM pricing.price_rule r
            LEFT JOIN pricing.current_publication p ON p.branch_id = r.branch_id
            LEFT JOIN pricing.rate_snapshot s ON (s.branch_id, s.observed_at) = (p.branch_id, p.snapshot_observed_at)
            WHERE r.branch_id = $1
            ORDER BY r.version DESC LIMIT 1
            """, branchId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken)
            ? new WriteState(reader.GetInt64(0), reader.GetDecimal(1),
                reader.IsDBNull(2) ? null : reader.GetInt64(2),
                reader.IsDBNull(3) ? null : reader.GetFieldValue<DateTimeOffset>(3),
                reader.IsDBNull(4) ? null : reader.GetDecimal(4))
            : null;
    }

    private static Task WritePublicationAsync(NpgsqlTransaction transaction, long branchId, long version,
        long ruleVersion, DateTimeOffset observedAt, decimal amount, CancellationToken cancellationToken) =>
        ExecuteAsync(transaction, cancellationToken, """
            INSERT INTO pricing.current_publication (branch_id, version, rule_version, snapshot_observed_at, amount)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (branch_id) DO UPDATE SET version = EXCLUDED.version, rule_version = EXCLUDED.rule_version,
                snapshot_observed_at = EXCLUDED.snapshot_observed_at, amount = EXCLUDED.amount
            """, branchId, version, ruleVersion, observedAt, amount);

    private static async Task ExecuteAsync(
        NpgsqlTransaction transaction, CancellationToken cancellationToken, string sql, params object[] values)
    {
        await using var command = Command(transaction, sql, values);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static NpgsqlCommand Command(NpgsqlTransaction transaction, string sql, params object[] values)
    {
        var command = new NpgsqlCommand(sql, transaction.Connection, transaction);
        foreach (var value in values)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = value });
        }

        return command;
    }

    private sealed record WriteState(
        long RuleVersion, decimal Spread, long? PublicationVersion, DateTimeOffset? ObservedAt, decimal? RawAmount);
}

internal sealed record PricingResult(string Status, long? RuleVersion = null, long? PublicationVersion = null);
