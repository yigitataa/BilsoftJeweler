using System.Data;
using System.Globalization;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

// Şube fiyatlarını PostgreSQL'den okur. Kur ve makas değişikliklerini şube başına sıralı ve atomik yazar.
internal sealed partial class PostgresPriceStore(NpgsqlDataSource dataSource, TimeProvider clock, JewelleryPriceRules jewelleryRules,
    MarketStreamOptions stream)
{
    internal FeedMonitor Feed { get; } = new();
    // Uygulama rolünün yazabilir bağlantı, gerekli tablo/işlev izinleri ve etkin satır güvenliğiyle çalıştığını denetler.
    public async Task<bool> IsReadyAsync(CancellationToken cancellationToken)
    {
        await using var command = dataSource.CreateCommand("""
            SELECT NOT current_setting('transaction_read_only')::boolean
                AND current_user = 'bilsoft_app'
                AND has_schema_privilege('pricing', 'USAGE')
                AND has_column_privilege('pricing.branch', 'id', 'SELECT')
                AND has_column_privilege('pricing.branch', 'slug', 'SELECT')
                AND has_function_privilege('pricing.branch_in_business(uuid, bigint)', 'EXECUTE')
                AND has_table_privilege('pricing.branch_membership', 'SELECT')
                AND has_table_privilege('pricing.rate_snapshot', 'SELECT')
                AND has_table_privilege('pricing.rate_snapshot', 'INSERT')
                AND has_table_privilege('pricing.price_rule', 'SELECT')
                AND has_table_privilege('pricing.price_rule', 'INSERT')
                AND has_table_privilege('pricing.current_publication', 'SELECT')
                AND has_table_privilege('pricing.current_publication', 'INSERT')
                AND has_table_privilege('pricing.current_publication', 'UPDATE')
                AND has_table_privilege('pricing.rule_audit', 'INSERT')
                AND row_security_active('pricing.branch_membership')
                AND row_security_active('pricing.rate_snapshot')
                AND row_security_active('pricing.price_rule')
                AND row_security_active('pricing.current_publication')
                AND row_security_active('pricing.rule_audit')
                AND has_table_privilege('pricing.market_quote', 'SELECT')
                AND has_table_privilege('pricing.market_quote', 'INSERT')
                AND has_table_privilege('pricing.market_quote', 'UPDATE')
                AND has_column_privilege('pricing.market_manual', 'version', 'SELECT')
                AND has_table_privilege('pricing.market_manual', 'INSERT')
                AND has_table_privilege('pricing.market_selection', 'SELECT')
                AND has_table_privilege('pricing.market_selection', 'INSERT')
                AND has_table_privilege('pricing.market_selection', 'UPDATE')
                AND row_security_active('pricing.market_quote')
                AND row_security_active('pricing.market_manual')
                AND row_security_active('pricing.market_selection')
            """);
        return await command.ExecuteScalarAsync(cancellationToken) is true;
    }

    // Kamu slug'ını şubeye çözer. Bilinen şubenin son yayınını kaynak zamanlarıyla okur, bilinmeyen slug için null döner.
    public async Task<PriceResponse?> ReadAsync(string slug, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        // Kamu sorgusu şube kimliğini bulduktan sonra özel fiyat satırları için yalnız o şubenin işlem kapsamını kurar.
        await using var branch = Command(transaction, "SELECT id FROM pricing.branch WHERE slug = $1", slug);
        if (await branch.ExecuteScalarAsync(cancellationToken) is not long branchId)
        {
            return null;
        }

        await SetBranchScopeAsync(transaction, branchId, cancellationToken);
        var publication = await ReadLegacyPublicationAsync(transaction, branchId, cancellationToken);
        return PricePresentation.Build(clock.GetUtcNow(), publication);
    }

    private static async Task<PricePublication?> ReadLegacyPublicationAsync(NpgsqlTransaction transaction, long branchId,
        CancellationToken cancellationToken)
    {
        await using var command = Command(transaction, """
            SELECT p.amount, p.version, s.observed_at, s.received_at
            FROM pricing.current_publication p
            JOIN pricing.rate_snapshot s ON (s.branch_id, s.observed_at) = (p.branch_id, p.snapshot_observed_at)
            WHERE p.branch_id = $1
            """, branchId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken)
            ? new PricePublication(reader.GetDecimal(0), reader.GetInt64(1),
                reader.GetFieldValue<DateTimeOffset>(2), reader.GetFieldValue<DateTimeOffset>(3))
            : null;
    }

    public async Task<IReadOnlyList<MemberBranch>> ListBranchesAsync(string subject, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await SetSubjectAsync(transaction, subject, cancellationToken);
        await using var command = Command(transaction, """
            SELECT b.id, b.slug, m.can_manage_price_rule
            FROM pricing.branch_membership m JOIN pricing.branch b ON b.id = m.branch_id
            WHERE m.subject = $1 ORDER BY b.slug
            """, subject);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var branches = new List<MemberBranch>();
        while (await reader.ReadAsync(cancellationToken))
        {
            branches.Add(new(reader.GetInt64(0).ToString(CultureInfo.InvariantCulture), reader.GetString(1), reader.GetBoolean(2)));
        }

        return branches;
    }

    // Kuralı okuyabilmek için doğrulanmış kullanıcının şube üyeliği gerekir. Kural veya üyelik yoksa null döner.
    public async Task<PrivatePriceRule?> GetRuleAsync(string subject, long branchId, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        if (!await HasBranchPermissionAsync(transaction, subject, branchId, write: false, cancellationToken))
        {
            return null;
        }

        await SetBranchScopeAsync(transaction, branchId, cancellationToken);
        await using var command = Command(transaction, """
            SELECT version, spread FROM pricing.price_rule WHERE branch_id = $1
            ORDER BY version DESC LIMIT 1
            """, branchId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? new(reader.GetInt64(0), reader.GetDecimal(1)) : null;
    }

    public async Task<PricingResult> ChangeRuleAsync(
        string subject, long branchId, long expectedVersion, decimal spread, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        // Yönetim yazımında şube üyeliği ve makas yönetme izni gerekir.
        if (!await HasBranchPermissionAsync(transaction, subject, branchId, write: true, cancellationToken))
        {
            return new("not_found");
        }

        await LockAndScopeBranchAsync(transaction, branchId, cancellationToken);
        return await ChangeScopedRuleAsync(transaction, branchId, expectedVersion, spread, cancellationToken);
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

        return await ChangeScopedRuleAsync(transaction, branchId, expectedVersion, spread, cancellationToken);
    }

    // Şube kapsamı ve kilidi hazırken makas değişikliğini doğrular. Kural, yayın ve denetimi tek işlemde kaydeder.
    private async Task<PricingResult> ChangeScopedRuleAsync(NpgsqlTransaction transaction,
        long branchId, long expectedVersion, decimal spread, CancellationToken cancellationToken)
    {
        var state = await ReadWriteStateAsync(transaction, branchId, cancellationToken);
        if (state is null)
        {
            return new("rule_missing");
        }

        // Sürümü aynı makas kontrolünden önce karşılaştır. Eski istemci güncel sürüm bilgisini conflict sonucu ile alır.
        if (state.RuleVersion != expectedVersion)
        {
            return new("conflict", state.RuleVersion, state.PublicationVersion);
        }

        if (state.Spread == spread)
        {
            return new("unchanged", state.RuleVersion, state.PublicationVersion);
        }

        var now = clock.GetUtcNow();
        // Değişen bir makasla yayın üretebilmek için son snapshot güncellik aralığında olmalı.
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

        // Yeni makas aynı snapshot ile üretilir. Yeni kural ve yayın sürümleri ile denetim satırı birlikte kalıcılaşır.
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
        await CommitMarketAsync(transaction, branchId, cancellationToken);
        return new("updated", ruleVersion, publicationVersion);
    }

    // İşletme ve şubeye ait yeni kur olayını kabul eder. Kullanılan kural, gelen snapshot ve yeni sürüm aynı işleme bağlıdır.
    public async Task<PricingResult> PublishRateAsync(
        Guid businessId, long branchId, decimal rawAmount, DateTimeOffset observedAt, CancellationToken cancellationToken,
        DirectionalQuote? buy = null)
    {
        observedAt = ToPostgresTimestamp(observedAt);
        var receivedAt = ToPostgresTimestamp(clock.GetUtcNow());
        // Saklanabilir UTC kaynak zamanı ve zaman sırasını veritabanına bağlanmadan önce denetle.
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

        // Yinelenen ve daha eski kaynak zamanı ile hesaplanamayan ham tutar mevcut yayını korur.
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
        if (buy is not null)
        {
            await WriteQuoteAsync(transaction, branchId, buy, observedAt, receivedAt, cancellationToken);
        }
        await CommitMarketAsync(transaction, branchId, cancellationToken);
        return new("published", state.RuleVersion, publicationVersion);
    }

    // UTC zamanı PostgreSQL'in mikrosaniye çözünürlüğüne indir. Aynı mikrosaniyeye denk gelen olaylar aynı anahtarı kullanır.
    private static DateTimeOffset ToPostgresTimestamp(DateTimeOffset time) =>
        new(time.UtcTicks - time.UtcTicks % 10, TimeSpan.Zero);

    // Doğrulanmış sub değerini işleme özgü ayarla. Okumada üyelik, yazımda yönetme yetkisi aranır.
    private static async Task<bool> HasBranchPermissionAsync(NpgsqlTransaction transaction,
        string subject, long branchId, bool write, CancellationToken cancellationToken)
    {
        await SetSubjectAsync(transaction, subject, cancellationToken);
        await using var command = Command(transaction, """
            SELECT EXISTS (SELECT FROM pricing.branch_membership
                           WHERE subject = $1 AND branch_id = $2 AND (NOT $3 OR can_manage_price_rule))
            """, subject, branchId, write);
        return await command.ExecuteScalarAsync(cancellationToken) is true;
    }

    // Operatör komutu önce işletme UUID'si ile şube kimliğinin sahiplik ilişkisini doğrular.
    private static async Task<bool> LockBranchAsync(
        NpgsqlTransaction transaction, Guid businessId, long branchId, CancellationToken cancellationToken)
    {
        await using var branch = Command(transaction, "SELECT pricing.branch_in_business($1, $2)", businessId, branchId);
        if (await branch.ExecuteScalarAsync(cancellationToken) is not true)
        {
            return false;
        }

        await LockAndScopeBranchAsync(transaction, branchId, cancellationToken);
        return true;
    }

    // Şube kimliğine göre alınan advisory lock aynı şubenin yazımlarını sıraya koyar. Kilit işlem sonunda çözülür.
    private static async Task LockAndScopeBranchAsync(
        NpgsqlTransaction transaction, long branchId, CancellationToken cancellationToken)
    {
        await ExecuteAsync(transaction, cancellationToken, "SELECT pg_advisory_xact_lock($1)", branchId);
        await SetBranchScopeAsync(transaction, branchId, cancellationToken);
    }

    // Son kuralı, varsa güncel yayın ve ham kurla birlikte okur. Sol birleştirme ilk kur henüz gelmediyse kuralı korur.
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

    // Şube başına tek güncel yayın vardır. İlk sürüm eklenir, sonraki sürümler aynı satırı günceller.
    private static Task WritePublicationAsync(NpgsqlTransaction transaction, long branchId, long version,
        long ruleVersion, DateTimeOffset observedAt, decimal amount, CancellationToken cancellationToken) =>
        ExecuteAsync(transaction, cancellationToken, """
            INSERT INTO pricing.current_publication (branch_id, version, rule_version, snapshot_observed_at, amount)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (branch_id) DO UPDATE SET version = EXCLUDED.version, rule_version = EXCLUDED.rule_version,
                snapshot_observed_at = EXCLUDED.snapshot_observed_at, amount = EXCLUDED.amount
            """, branchId, version, ruleVersion, observedAt, amount);

    // İlk yayın oluşuncaya kadar sürüm, gözlem zamanı ve ham kur boş olabilir.
    private sealed record WriteState(
        long RuleVersion, decimal Spread, long? PublicationVersion, DateTimeOffset? ObservedAt, decimal? RawAmount);
}

// Yönetim GET isteğinin özel yanıtı.
internal sealed record PrivatePriceRule(long RuleVersion, decimal Spread);
internal sealed record MemberBranch(string Id, string Slug, bool CanManagePriceRule);
// İşlem durumu ile mevcut veya yeni kural/yayın sürümlerini taşır.
internal sealed record PricingResult(string Status, long? RuleVersion = null, long? PublicationVersion = null);
