using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Cash;

internal sealed class CashStore(NpgsqlDataSource dataSource, CashClock clock)
{
    private readonly byte[] confirmationKey = RandomNumberGenerator.GetBytes(32);

    private const string DayColumns = """
        id, business_date, opening_amount, opened_by, opened_at, closed_at, closed_by, counted_amount,
        closing_expected_amount, closing_card_amount, reopen_count
        """;
    internal const string SignedCash = """
        CASE WHEN m.kind IN ('cash_in', 'sale_cash', 'customer_collection', 'exchange_cash_in', 'exchange_reverse_in', 'fx_sell',
                              'repair_fee', 'order_deposit', 'order_balance')
             THEN m.amount
             WHEN m.kind IN ('cash_out', 'expense', 'refund_cash', 'purchase_cash', 'supplier_payment', 'gold_purchase',
                           'exchange_cash_out', 'exchange_reverse_out', 'fx_buy', 'fine_payment', 'order_deposit_refund')
             THEN -m.amount ELSE 0 END
        """;
    internal const string SignedCard = """
        CASE WHEN m.kind IN ('card_in', 'sale_card') THEN m.amount WHEN m.kind = 'refund_card' THEN -m.amount ELSE 0 END
        """;

    private const string MovementColumns = "id, day_id, kind, amount, reason, operation_reference, actor_subject, occurred_at";

    public async Task<CashSnapshot?> ReadAsync(string subject, long branchId, CancellationToken cancel, Guid? dayId = null)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancel);
        var access = await ScopeAsync(transaction, subject, branchId, cancel);
        if (access is null)
        {
            return null;
        }

        var today = CashClock.BusinessDate(clock.UtcNow());
        var day = dayId is { } id ? await FindDayAsync(transaction, branchId, id, cancel)
            : await FindVisibleDayAsync(transaction, branchId, today, cancel);
        if (day is null)
        {
            return dayId is null ? new(today, access.Permissions, null) : null;
        }

        var totals = await GetTotalsAsync(transaction, branchId, day, cancel);
        return new(today, access.Permissions, await ReadDayDetailsAsync(transaction, branchId, day, totals, cancel));
    }

    internal static async Task<CashDaySummary?> ReadSummaryAsync(NpgsqlTransaction transaction, long branchId,
        DateOnly today, CancellationToken cancel)
    {
        var day = await FindVisibleDayAsync(transaction, branchId, today, cancel);
        if (day is null)
        {
            return null;
        }

        var totals = await GetTotalsAsync(transaction, branchId, day, cancel);
        return ToSummary(day, totals);
    }

    internal static async Task<List<CashDaySummary>> ReadRangeAsync(NpgsqlTransaction transaction, long branchId,
        DateOnly from, DateOnly to, CancellationToken cancel)
    {
        var days = new List<CashDaySummary>();
        await using var command = Command(transaction, $"""
            SELECT {DayColumns}, opening_amount + totals.cash_delta, totals.card
            FROM cash.register_day d
            CROSS JOIN LATERAL (
                SELECT COALESCE(sum({SignedCash}), 0) AS cash_delta, COALESCE(sum({SignedCard}), 0) AS card
                FROM cash.movement m WHERE m.branch_id = d.branch_id AND m.day_id = d.id
            ) totals
            WHERE d.branch_id = $1 AND d.business_date BETWEEN $2 AND $3
            ORDER BY d.business_date DESC
            """, branchId, from, to);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        while (await reader.ReadAsync(cancel))
        {
            var day = ReadDay(reader);
            var totals = day.ClosedAt is null ? new CashTotals(reader.GetDecimal(11), reader.GetDecimal(12))
                : new CashTotals(day.ClosingExpected!.Value, day.ClosingCard!.Value);
            days.Add(ToSummary(day, totals));
        }
        return days;
    }

    private static CashDaySummary ToSummary(DayRow day, CashTotals totals) =>
        new(day.Id, day.BusinessDate, day.ClosedAt is null, CashAmounts.Format(totals.Expected),
            CashAmounts.Format(totals.Card), CashAmounts.Format(day.Opening),
            day.Counted is { } counted ? CashAmounts.Format(counted) : null,
            day.Counted is { } actual ? CashAmounts.Format(actual - totals.Expected) : null, day.ReopenCount);

    internal static CashReopening ReadReopening(NpgsqlDataReader reader) =>
        new(reader.GetInt32(0), reader.GetFieldValue<DateTimeOffset>(1), reader.GetString(2),
            CashAmounts.Format(reader.GetDecimal(3)), CashAmounts.Format(reader.GetDecimal(4)),
            CashAmounts.Format(reader.GetDecimal(5)), reader.GetFieldValue<DateTimeOffset>(6), reader.GetString(7),
            CashAmounts.Format(reader.GetDecimal(3) - reader.GetDecimal(4)));

    private static Task<CashTotals> GetTotalsAsync(NpgsqlTransaction transaction, long branchId, DayRow day,
        CancellationToken cancel) =>
        day.ClosedAt is null ? ReadTotalsAsync(transaction, branchId, day, cancel)
            : Task.FromResult(new CashTotals(day.ClosingExpected!.Value, day.ClosingCard!.Value));

    public Task<CashResult<CashDay>> OpenAsync(string subject, long branchId, decimal opening, CancellationToken cancel) =>
        WriteAsync<CashDay>(subject, branchId, access => access.Permissions.CanOpen,
            (transaction, now) => OpenInTransactionAsync(transaction, subject, branchId, opening, now, cancel), cancel);

    internal static async Task<CashResult<CashDay>> OpenInTransactionAsync(NpgsqlTransaction transaction,
        string subject, long branchId, decimal opening, DateTimeOffset now, CancellationToken cancel)
    {
        var today = CashClock.BusinessDate(now);
        var current = await FindVisibleDayAsync(transaction, branchId, today, cancel);
        if (current is not null)
        {
            return new(current.BusinessDate != today ? "previous_day_open" : "day_already_exists",
                BusinessDate: current.BusinessDate);
        }

        await using var command = Command(transaction, $"""
            INSERT INTO cash.register_day (branch_id, id, business_date, opening_amount, opened_by, opened_at)
            VALUES ($1, $2, $3, $4, $5, $6) RETURNING {DayColumns}
            """, branchId, Guid.NewGuid(), today, opening, subject, now);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        await reader.ReadAsync(cancel);
        return new("created", ToDay(ReadDay(reader), new(opening, 0), [], []));
    }

    public Task<CashResult<CashDay>> ReopenAsync(string subject, long branchId, Guid dayId, int reopenCount,
        CancellationToken cancel) =>
        WriteAsync<CashDay>(subject, branchId, access => access.Permissions.CanOpen && access.Permissions.CanClose,
            async (transaction, now) =>
            {
                var day = await FindDayAsync(transaction, branchId, dayId, cancel);
                if (day is null)
                {
                    return new("not_found");
                }
                if (day.BusinessDate != CashClock.BusinessDate(now))
                {
                    return new("reopen_day_mismatch", BusinessDate: day.BusinessDate);
                }
                if (day.ClosedAt is null || day.ReopenCount != reopenCount)
                {
                    return new("cash_changed", BusinessDate: day.BusinessDate);
                }

                await using var command = Command(transaction, "SELECT cash.reopen_day($1, $2, $3, $4)",
                    branchId, dayId, reopenCount, now);
                if (await command.ExecuteScalarAsync(cancel) is not true)
                {
                    return new("cash_changed", BusinessDate: day.BusinessDate);
                }

                var reopened = day with { ClosedAt = null, ClosedBy = null, Counted = null, ReopenCount = reopenCount + 1 };
                var totals = new CashTotals(day.ClosingExpected!.Value, day.ClosingCard!.Value);
                return new("reopened", await ReadDayDetailsAsync(transaction, branchId, reopened, totals, cancel));
            }, cancel);

    public Task<CashResult<CashMovement>> MoveAsync(string subject, long branchId, Guid dayId,
        CashMovementInput input, CancellationToken cancel) =>
        WriteAsync<CashMovement>(subject, branchId, access => access.Permissions.CanWriteMovement,
            (transaction, now) => AddMovementAsync(transaction, subject, branchId, dayId, now, input, cancel), cancel);

    public Task<CashResult<CashDay>> CloseAsync(string subject, long branchId, Guid dayId, decimal counted,
        int reopenCount, string? confirmation, CancellationToken cancel) =>
        WriteAsync<CashDay>(subject, branchId, access => access.Permissions.CanClose, async (transaction, now) =>
        {
            var day = await FindDayAsync(transaction, branchId, dayId, cancel);
            if (day is null)
            {
                return new("not_found");
            }
            if (day.ClosedAt is not null)
            {
                return new("cash_closed", BusinessDate: day.BusinessDate);
            }
            if (day.ReopenCount != reopenCount)
            {
                return new("cash_changed", BusinessDate: day.BusinessDate);
            }

            var totals = await ReadTotalsAsync(transaction, branchId, day, cancel);
            if (counted != totals.Expected || confirmation is not null)
            {
                // Bind the second click to this operator, count, and locked view of the cash day.
                var challenge = HMACSHA256.HashData(confirmationKey, JsonSerializer.SerializeToUtf8Bytes(new
                {
                    subject, branchId, dayId, reopenCount, totals.MovementCount,
                    Counted = CashAmounts.Format(counted), Expected = CashAmounts.Format(totals.Expected),
                    Card = CashAmounts.Format(totals.Card)
                }));
                if (confirmation is null || !CryptographicOperations.FixedTimeEquals(challenge, Convert.FromHexString(confirmation)))
                {
                    return counted == totals.Expected ? new("cash_changed", BusinessDate: day.BusinessDate) :
                        new("count_mismatch", BusinessDate: day.BusinessDate, Reconciliation:
                            new(CashAmounts.Format(totals.Expected), CashAmounts.Format(counted), CashAmounts.Format(counted - totals.Expected)),
                            Confirmation: Convert.ToHexString(challenge));
                }
            }

            await using var close = Command(transaction, """
                UPDATE cash.register_day SET closed_by = $3, closed_at = $4, counted_amount = $5,
                    closing_expected_amount = $6, closing_card_amount = $7
                WHERE branch_id = $1 AND id = $2 RETURNING id
                """, branchId, dayId, subject, now, counted, totals.Expected, totals.Card);
            if (await close.ExecuteScalarAsync(cancel) is not Guid)
            {
                return new("forbidden");
            }
            var closed = day with { ClosedAt = now, ClosedBy = subject, Counted = counted };
            return new("closed", await ReadDayDetailsAsync(transaction, branchId, closed, totals, cancel));
        }, cancel);

    // The sales/refunds caller owns the open transaction and commits or rolls it back with its other writes.
    // Acquire the branch lock before taking any sale or stock locks. No cash HTTP route publishes these kinds.
    public async Task<CashResult<CashMovement>> AppendCommerceMovementAsync(NpgsqlTransaction transaction,
        string subject, long branchId, CommerceCashInput entry, CancellationToken cancel, DateTimeOffset? occurredAt = null)
    {
        if (entry.Id == Guid.Empty || !CashAmounts.IsMovementAmount(entry.Amount) ||
            entry.Reference.Trim() is not { Length: > 0 and <= 80 } || entry.Reference.Any(char.IsControl))
        {
            return new("invalid_movement");
        }
        if (transaction.IsolationLevel != IsolationLevel.ReadCommitted)
        {
            throw new InvalidOperationException("Cash writes require a read-committed transaction.");
        }

        var access = await ScopeAsync(transaction, subject, branchId, cancel);
        if (access is null)
        {
            return new("not_found");
        }

        var (kind, permitted, reason) = entry.Kind switch
        {
            CommerceCashKind.SaleCash => ("sale_cash", access.CanSell, "Satış tahsilatı"),
            CommerceCashKind.SaleCard => ("sale_card", access.CanSell, "Satış tahsilatı"),
            CommerceCashKind.RefundCash => ("refund_cash", access.CanRefund, "Satış iadesi"),
            CommerceCashKind.RefundCard => ("refund_card", access.CanRefund, "Satış iadesi"),
            CommerceCashKind.PurchaseCash => ("purchase_cash",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Peşin tedarikçi alımı"),
            CommerceCashKind.SupplierPayment => ("supplier_payment",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Tedarikçi ödemesi"),
            CommerceCashKind.CustomerCollection => ("customer_collection",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Müşteri tahsilatı"),
            CommerceCashKind.GoldPurchase => ("gold_purchase",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Hurda altın alımı"),
            CommerceCashKind.ExchangeIn => ("exchange_cash_in",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Takas farkı tahsilatı"),
            CommerceCashKind.ExchangeOut => ("exchange_cash_out",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Takas farkı ödemesi"),
            CommerceCashKind.ExchangeReverseIn => ("exchange_reverse_in",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Takas iadesi nakit girişi"),
            CommerceCashKind.ExchangeReverseOut => ("exchange_reverse_out",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Takas iadesi nakit çıkışı"),
            CommerceCashKind.FxBuy => ("fx_buy", access.Permissions.CanWriteMovement, "Mağaza müşteriden döviz aldı"),
            CommerceCashKind.FxSell => ("fx_sell", access.Permissions.CanWriteMovement, "Mağaza müşteriye döviz sattı"),
            CommerceCashKind.FinePayment => ("fine_payment",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Has gram borcu TL ödemesi"),
            CommerceCashKind.RepairFee => ("repair_fee",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Tamir bedeli tahsilatı"),
            CommerceCashKind.OrderDeposit => ("order_deposit",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Özel sipariş kaporası"),
            CommerceCashKind.OrderBalance => ("order_balance",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Özel sipariş kalan tahsilatı"),
            CommerceCashKind.OrderDepositRefund => ("order_deposit_refund",
                await HasCommercePermissionAsync(transaction, subject, branchId, entry.Kind, cancel), "Özel sipariş kapora iadesi"),
            _ => throw new ArgumentOutOfRangeException(nameof(entry)),
        };
        if (!permitted)
        {
            return new("forbidden");
        }

        await LockBranchAsync(transaction, branchId, cancel);
        var now = occurredAt ?? clock.UtcNow();
        var day = await FindVisibleDayAsync(transaction, branchId, CashClock.BusinessDate(now), cancel);
        return day is null ? new("cash_not_open") : await AddMovementAsync(transaction, subject, branchId, day.Id, now,
            new(entry.Id, kind, entry.Amount, reason, entry.Reference.Trim()), cancel);
    }

    internal static async Task<CashResult<CommerceCashDay>> RequireOpenDayAsync(NpgsqlTransaction transaction,
        long branchId, DateTimeOffset now, CancellationToken cancel)
    {
        var date = CashClock.BusinessDate(now);
        var day = await FindVisibleDayAsync(transaction, branchId, date, cancel);
        return day switch
        {
            null => new("cash_not_open"),
            { ClosedAt: not null } => new("cash_closed"),
            _ when day.BusinessDate != date => new("previous_day_open"),
            _ => new("found", new(day.Id, day.BusinessDate))
        };
    }

    private static async Task<bool> HasCommercePermissionAsync(NpgsqlTransaction transaction, string subject, long branchId,
        CommerceCashKind kind, CancellationToken cancel)
    {
        var permission = kind switch
        {
            CommerceCashKind.PurchaseCash => "can_manage_purchases AND can_receive_stock",
            CommerceCashKind.SupplierPayment or CommerceCashKind.FinePayment => "can_manage_purchases",
            CommerceCashKind.CustomerCollection => "can_collect_receivables",
            CommerceCashKind.GoldPurchase => "can_buy_gold",
            CommerceCashKind.ExchangeIn or CommerceCashKind.ExchangeOut => "can_exchange_gold AND can_create_sale",
            CommerceCashKind.ExchangeReverseIn or CommerceCashKind.ExchangeReverseOut => "can_manage_gold AND can_return_sale",
            CommerceCashKind.RepairFee or CommerceCashKind.OrderDeposit or CommerceCashKind.OrderBalance =>
                "can_manage_accounts AND can_collect_receivables",
            CommerceCashKind.OrderDepositRefund => "can_manage_accounts AND can_return_sale",
            _ => throw new ArgumentOutOfRangeException(nameof(kind))
        };
        await using var command = Command(transaction, $"""
            SELECT {permission} FROM pricing.branch_membership WHERE subject = $1 AND branch_id = $2
            """, subject, branchId);
        return await command.ExecuteScalarAsync(cancel) is true;
    }

    private async Task<CashResult<T>> WriteAsync<T>(string subject, long branchId, Func<CashAccess, bool> allowed,
        Func<NpgsqlTransaction, DateTimeOffset, Task<CashResult<T>>> write, CancellationToken cancel) where T : class
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancel);
        var access = await ScopeAsync(transaction, subject, branchId, cancel);
        if (access is null || !allowed(access))
        {
            return new(access is null ? "not_found" : "forbidden");
        }

        await LockBranchAsync(transaction, branchId, cancel);
        var result = await write(transaction, clock.UtcNow());
        await transaction.CommitAsync(cancel);
        return result;
    }

    private static async Task<CashResult<CashMovement>> AddMovementAsync(NpgsqlTransaction transaction, string subject,
        long branchId, Guid dayId, DateTimeOffset now, CashMovementInput input, CancellationToken cancel)
    {
        var day = await FindDayAsync(transaction, branchId, dayId, cancel);
        if (day is null)
        {
            return new("not_found");
        }

        // A retry can acknowledge a write already committed even after the day has closed.
        await using (var command = Command(transaction, $"""
            SELECT {MovementColumns} FROM cash.movement WHERE branch_id = $1 AND id = $2
            """, branchId, input.Id))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            if (await reader.ReadAsync(cancel))
            {
                var saved = ReadMovement(reader, branchId, day.BusinessDate);
                return saved.DayId == dayId && saved.ActorSubject == subject && saved.Kind == input.Kind &&
                    saved.Amount == CashAmounts.Format(input.Amount) && saved.Reason == input.Reason && saved.Reference == input.Reference
                    ? new("replayed", saved) : new("movement_conflict");
            }
        }

        if (day.ClosedAt is not null)
        {
            return new("cash_closed", BusinessDate: day.BusinessDate);
        }
        if (day.BusinessDate != CashClock.BusinessDate(now))
        {
            return new("previous_day_open", BusinessDate: day.BusinessDate);
        }

        await using var insert = Command(transaction, $"""
            INSERT INTO cash.movement (branch_id, day_id, id, kind, amount, reason, operation_reference, actor_subject, occurred_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            ON CONFLICT DO NOTHING RETURNING {MovementColumns}
            """, branchId, dayId, input.Id, input.Kind, input.Amount, input.Reason, input.Reference, subject, now);
        await using var written = await insert.ExecuteReaderAsync(cancel);
        return await written.ReadAsync(cancel) ? new("created", ReadMovement(written, branchId, day.BusinessDate)) :
            new("movement_conflict");
    }

    internal static Task LockBranchAsync(NpgsqlTransaction transaction, long branchId, CancellationToken cancel) =>
        // Pricing holds positive branch keys. Cash uses the corresponding negative keys for all its writes.
        ExecuteAsync(transaction, cancel, "SELECT pg_advisory_xact_lock(-$1::bigint)", branchId);

    private static async Task<CashAccess?> ScopeAsync(NpgsqlTransaction transaction, string subject, long branchId,
        CancellationToken cancel)
    {
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, branchId, cancel);
        await using var command = Command(transaction, """
            SELECT can_open_cash, can_write_cash_movement, can_close_cash, can_create_sale, can_return_sale
            FROM pricing.branch_membership WHERE subject = $1 AND branch_id = $2
            """, subject, branchId);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel)
            ? new(new(reader.GetBoolean(0), reader.GetBoolean(1), reader.GetBoolean(2)), reader.GetBoolean(3), reader.GetBoolean(4))
            : null;
    }

    private static async Task<DayRow?> FindVisibleDayAsync(NpgsqlTransaction transaction, long branchId, DateOnly date,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, $"""
            SELECT {DayColumns} FROM cash.register_day WHERE branch_id = $1
                AND (closed_at IS NULL OR business_date = $2)
            ORDER BY (closed_at IS NULL) DESC LIMIT 1
            """, branchId, date);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? ReadDay(reader) : null;
    }

    private static async Task<DayRow?> FindDayAsync(NpgsqlTransaction transaction, long branchId, Guid dayId,
        CancellationToken cancel)
    {
        await using var command = Command(transaction,
            $"SELECT {DayColumns} FROM cash.register_day WHERE branch_id = $1 AND id = $2", branchId, dayId);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? ReadDay(reader) : null;
    }

    internal static async Task<decimal> AvailableCashAsync(NpgsqlTransaction transaction, long branchId, Guid dayId,
        CancellationToken cancel)
    {
        var day = await FindDayAsync(transaction, branchId, dayId, cancel)
            ?? throw new InvalidOperationException("The locked cash day must exist.");
        return (await ReadTotalsAsync(transaction, branchId, day, cancel)).Expected;
    }

    private static async Task<CashTotals> ReadTotalsAsync(NpgsqlTransaction transaction, long branchId, DayRow day,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, $"""
            SELECT COALESCE(sum({SignedCash}), 0), COALESCE(sum({SignedCard}), 0), count(*)
            FROM cash.movement m WHERE m.branch_id = $1 AND m.day_id = $2
            """, branchId, day.Id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        await reader.ReadAsync(cancel);
        return new(day.Opening + reader.GetDecimal(0), reader.GetDecimal(1), reader.GetInt64(2));
    }

    private static async Task<List<CashMovement>> ReadMovementsAsync(NpgsqlTransaction transaction, long branchId, DayRow day,
        CancellationToken cancel)
    {
        var movements = new List<CashMovement>();
        await using var command = Command(transaction, $"""
            SELECT {MovementColumns} FROM cash.movement
            WHERE branch_id = $1 AND day_id = $2 ORDER BY occurred_at DESC, id DESC
            """, branchId, day.Id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        while (await reader.ReadAsync(cancel))
        {
            movements.Add(ReadMovement(reader, branchId, day.BusinessDate));
        }
        return movements;
    }

    private static async Task<CashDay> ReadDayDetailsAsync(NpgsqlTransaction transaction, long branchId, DayRow day,
        CashTotals totals, CancellationToken cancel)
    {
        var movements = await ReadMovementsAsync(transaction, branchId, day, cancel);
        var reopenings = new List<CashReopening>();
        if (day.ReopenCount > 0)
        {
            await using var command = Command(transaction, """
                SELECT sequence, closed_at, closed_by, counted_amount, expected_amount, card_amount, reopened_at, reopened_by
                FROM cash.register_reopening WHERE branch_id = $1 AND day_id = $2 ORDER BY sequence DESC
                """, branchId, day.Id);
            await using var reader = await command.ExecuteReaderAsync(cancel);
            while (await reader.ReadAsync(cancel))
            {
                reopenings.Add(ReadReopening(reader));
            }
        }
        return ToDay(day, totals, movements, reopenings);
    }

    private static DayRow ReadDay(NpgsqlDataReader reader) => new(reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1),
        reader.GetDecimal(2), reader.GetString(3), reader.GetFieldValue<DateTimeOffset>(4),
        reader.IsDBNull(5) ? null : reader.GetFieldValue<DateTimeOffset>(5), reader.IsDBNull(6) ? null : reader.GetString(6),
        ReadOptionalDecimal(reader, 7), ReadOptionalDecimal(reader, 8), ReadOptionalDecimal(reader, 9), reader.GetInt32(10));

    private static decimal? ReadOptionalDecimal(NpgsqlDataReader reader, int index) =>
        reader.IsDBNull(index) ? null : reader.GetDecimal(index);

    private static CashDay ToDay(DayRow day, CashTotals totals, List<CashMovement> movements, List<CashReopening> reopenings) =>
        new(day.Id, day.BusinessDate, CashAmounts.Format(day.Opening), day.OpenedBy, day.OpenedAt,
            CashAmounts.Format(totals.Expected), CashAmounts.Format(totals.Card),
            day.ClosedAt, day.ClosedBy, day.Counted is { } counted ? CashAmounts.Format(counted) : null,
            movements, day.ReopenCount, reopenings);

    private static CashMovement ReadMovement(NpgsqlDataReader reader, long branchId, DateOnly businessDate) =>
        new(reader.GetGuid(0), branchId, reader.GetGuid(1), businessDate, reader.GetString(2), CashAmounts.Format(reader.GetDecimal(3)),
            reader.GetString(4), reader.GetString(5), reader.GetString(6), reader.GetFieldValue<DateTimeOffset>(7));

    private sealed record CashAccess(CashPermissions Permissions, bool CanSell, bool CanRefund);
    private sealed record CashTotals(decimal Expected, decimal Card, long MovementCount = 0);
    private sealed record DayRow(Guid Id, DateOnly BusinessDate, decimal Opening, string OpenedBy, DateTimeOffset OpenedAt,
        DateTimeOffset? ClosedAt, string? ClosedBy, decimal? Counted, decimal? ClosingExpected, decimal? ClosingCard, int ReopenCount);
}
