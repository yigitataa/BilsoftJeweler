using System.Data;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal sealed partial class PostgresPriceStore
{
    public async Task<MarketPublication?> ReadMarketAsync(string slug, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken);
        await using var lookup = Command(transaction, "SELECT id FROM pricing.branch WHERE slug = $1", slug);
        if (await lookup.ExecuteScalarAsync(cancellationToken) is not long branchId)
        {
            return null;
        }

        await SetBranchScopeAsync(transaction, branchId, cancellationToken);
        var market = await ReadMarketAsync(transaction, branchId, cancellationToken);
        return new(market.ServerTime, market.Prices.Where(price => market.PublishedSymbols.Contains(price.Symbol)).ToArray(), market.StreamVersion);
    }

    public async Task<PrivateMarket?> ReadMarketAsync(string subject, long branchId, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken);
        if (!await HasBranchPermissionAsync(transaction, subject, branchId, write: false, cancellationToken))
        {
            return null;
        }

        await SetBranchScopeAsync(transaction, branchId, cancellationToken);
        return await ReadMarketAsync(transaction, branchId, cancellationToken);
    }

    public async Task<MarketWriteResult> SetManualPriceAsync(string subject, long branchId, ManualPriceChange change,
        CancellationToken cancellationToken)
    {
        var item = MarketPrices.Find(change.Symbol);
        var reason = change.Reason?.Trim();
        if (item is null || item.Unit != change.Unit || change.Direction is not (MarketPrices.Buy or MarketPrices.Sell) ||
            change.Amount is not { } amount || !MarketPrices.ValidAmount(amount) ||
            reason is not { Length: >= 1 and <= 500 } || reason.Contains('\0') ||
            change.ValidForSeconds is not (>= 1 and <= 86400) || change.ExpectedVersion is not >= 0)
        {
            return new("invalid_request");
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        if (!await HasBranchPermissionAsync(transaction, subject, branchId, write: true, cancellationToken))
        {
            return new("not_found");
        }

        await LockAndScopeBranchAsync(transaction, branchId, cancellationToken);
        await using var revision = Command(transaction, """
            SELECT COALESCE(max(version), 0) FROM pricing.market_manual
            WHERE branch_id = $1 AND symbol = $2 AND direction = $3
            """, branchId, item.Symbol, change.Direction);
        var version = (long)(await revision.ExecuteScalarAsync(cancellationToken))!;
        if (change.ExpectedVersion != version)
        {
            return new("conflict", version);
        }

        var now = ToPostgresTimestamp(clock.GetUtcNow());
        var next = checked(version + 1);
        await ExecuteAsync(transaction, cancellationToken, """
            INSERT INTO pricing.market_manual
                (branch_id, symbol, direction, version, amount, reason, changed_by, changed_at, expires_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            """, branchId, item.Symbol, change.Direction, next, amount, reason, subject, now,
            now.AddSeconds(change.ValidForSeconds.Value));
        await CommitMarketAsync(transaction, branchId, cancellationToken);
        return new("updated", next);
    }

    public async Task<MarketWriteResult> SetSelectionAsync(string subject, long branchId, MarketSelectionChange change,
        CancellationToken cancellationToken)
    {
        if (change.Symbols is not { } symbols || change.ExpectedVersion is not >= 0 ||
            symbols.Length > MarketPrices.Items.Count || symbols.Distinct().Count() != symbols.Length ||
            symbols.Any(symbol => MarketPrices.Find(symbol) is null))
        {
            return new("invalid_request");
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        if (!await HasBranchPermissionAsync(transaction, subject, branchId, write: true, cancellationToken))
        {
            return new("not_found");
        }

        await LockAndScopeBranchAsync(transaction, branchId, cancellationToken);
        var current = await ReadSelectionAsync(transaction, branchId, cancellationToken);
        if (current.Version != change.ExpectedVersion)
        {
            return new("conflict", current.Version);
        }

        var ordered = MarketPrices.Symbols().Where(symbols.Contains).ToArray();
        if (ordered.SequenceEqual(current.Symbols))
        {
            return new("unchanged", current.Version);
        }

        var next = checked(current.Version + 1);
        await ExecuteAsync(transaction, cancellationToken, """
            INSERT INTO pricing.market_selection (branch_id, version, symbols) VALUES ($1, $2, $3)
            ON CONFLICT (branch_id) DO UPDATE SET version = EXCLUDED.version, symbols = EXCLUDED.symbols
            """, branchId, next, ordered);
        await CommitMarketAsync(transaction, branchId, cancellationToken);
        return new("updated", next);
    }

    public async Task<bool> PublishDirectionalRatesAsync(Guid businessId, long branchId,
        IReadOnlyList<DirectionalQuote> quotes, DateTimeOffset observedAt, CancellationToken cancellationToken)
    {
        var receivedAt = ToPostgresTimestamp(clock.GetUtcNow());
        observedAt = ToPostgresTimestamp(observedAt);
        if (observedAt == DateTimeOffset.MinValue || observedAt > receivedAt ||
            observedAt > DateTimeOffset.MaxValue - PricePresentation.Freshness)
        {
            return false;
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        if (!await LockBranchAsync(transaction, businessId, branchId, cancellationToken))
        {
            return false;
        }

        var changed = false;
        foreach (var quote in quotes)
        {
            changed |= await WriteQuoteAsync(transaction, branchId, quote, observedAt, receivedAt, cancellationToken);
        }

        await CommitMarketAsync(transaction, branchId, cancellationToken, changed);
        return true;
    }

    private static async Task<bool> WriteQuoteAsync(NpgsqlTransaction transaction, long branchId, DirectionalQuote quote,
        DateTimeOffset observedAt, DateTimeOffset receivedAt, CancellationToken cancellationToken)
    {
        await using var command = Command(transaction, """
            INSERT INTO pricing.market_quote (branch_id, symbol, direction, amount, observed_at, received_at)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (branch_id, symbol, direction) DO UPDATE
            SET amount = EXCLUDED.amount, observed_at = EXCLUDED.observed_at, received_at = EXCLUDED.received_at,
                version = market_quote.version + 1
            WHERE market_quote.observed_at < EXCLUDED.observed_at
            """, branchId, quote.Symbol, quote.Direction, quote.Amount, observedAt, receivedAt);
        return await command.ExecuteNonQueryAsync(cancellationToken) != 0;
    }

    internal async Task<PrivateMarket> ReadMarketAsync(NpgsqlTransaction transaction, long branchId,
        CancellationToken cancellationToken)
    {
        var selection = await ReadSelectionAsync(transaction, branchId, cancellationToken);
        var legacy = await ReadLegacyPublicationAsync(transaction, branchId, cancellationToken);
        var automatic = await ReadValuesAsync(transaction, branchId, manual: false, cancellationToken);
        if (legacy is not null)
        {
            automatic[(MarketPrices.Gold, MarketPrices.Sell)] = MarketValue.Automatic(legacy.Amount,
                "BRANCH_GOLD_SELL_RULE", "RULE", legacy.ObservedAt, legacy.Version);
        }

        var manual = await ReadValuesAsync(transaction, branchId, manual: true, cancellationToken);
        var now = clock.GetUtcNow();
        var prices = new List<MarketPrice>(MarketPrices.Items.Count * MarketPrices.Directions.Count);
        foreach (var item in MarketPrices.Items)
        {
            var rule = jewelleryRules.Find(item.Symbol);
            foreach (var direction in MarketPrices.Directions)
            {
                var key = (item.Symbol, direction);
                var derived = rule?.Derive(item, direction, automatic.GetValueOrDefault((MarketPrices.Gold, direction)));
                var prerequisite = item.FineGrams.HasValue
                    ? "Trunçgil ziynet fiyatı veya geçerli şube hesaplaması gerekiyor."
                    : item.Symbol == MarketPrices.Gold && direction == MarketPrices.Sell
                        ? "Geçerli XAU/TRY gram gözlemi ve şube satış kuralı gerekiyor."
                        : "Doğrulanmış, yönlü piyasa gözlemi gerekiyor.";
                var direct = automatic.GetValueOrDefault(key);
                var price = MarketPrices.Present(item, direction, direct ?? derived,
                    manual.GetValueOrDefault(key), now, prerequisite);
                if (price.Status == "CHECKING")
                {
                    var symbol = direct is null ? MarketPrices.Gold : item.Symbol;
                    price = price with { Status = Feed.Status(branchId, symbol, price.ObservedAt, now) };
                }
                prices.Add(price);
            }
        }

        // Sürüm ve fiyat satırları aynı RepeatableRead görüntüsünden okunur.
        await using var version = Command(transaction,
            "SELECT stream_version FROM pricing.branch b WHERE id = $1", branchId);
        var streamVersion = await version.ExecuteScalarAsync(cancellationToken) as long? ?? 0;
        return new(now, prices, selection.Version, selection.Symbols, manual.Select(entry =>
            new ManualRevision(entry.Key.Symbol, entry.Key.Direction, entry.Value.Version)).ToArray(), streamVersion);
    }

    private static async Task<(long Version, string[] Symbols)> ReadSelectionAsync(NpgsqlTransaction transaction,
        long branchId, CancellationToken cancellationToken)
    {
        await using var command = Command(transaction, """
            SELECT version, symbols FROM pricing.market_selection WHERE branch_id = $1
            """, branchId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken)
            ? (reader.GetInt64(0), reader.GetFieldValue<string[]>(1))
            : (0, MarketPrices.Symbols());
    }

    private static async Task<Dictionary<(string Symbol, string Direction), MarketValue>> ReadValuesAsync(
        NpgsqlTransaction transaction, long branchId, bool manual, CancellationToken cancellationToken)
    {
        await using var command = Command(transaction, manual ? """
            SELECT DISTINCT ON (symbol, direction) symbol, direction, amount, version, changed_at, expires_at
            FROM pricing.market_manual WHERE branch_id = $1 ORDER BY symbol, direction, version DESC
            """ : """
            SELECT symbol, direction, amount, version, observed_at FROM pricing.market_quote WHERE branch_id = $1
            """, branchId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var values = new Dictionary<(string, string), MarketValue>();
        while (await reader.ReadAsync(cancellationToken))
        {
            var amount = reader.GetDecimal(2);
            var version = reader.GetInt64(3);
            var at = reader.GetFieldValue<DateTimeOffset>(4);
            var value = manual
                ? new MarketValue(amount, "BRANCH_MANUAL", "MANUAL", at, reader.GetFieldValue<DateTimeOffset>(5), version)
                : MarketValue.Automatic(amount, "TRUNCGIL", "PROVIDER", at, version);
            values.Add((reader.GetString(0), reader.GetString(1)), value);
        }

        return values;
    }
}
