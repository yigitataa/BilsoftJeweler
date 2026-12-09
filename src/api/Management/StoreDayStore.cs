using System.Data;
using Bilsoft.Kuyumculuk.Api.Cash;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Management;

internal sealed class StoreDayStore(NpgsqlDataSource dataSource, CashClock clock)
{
    private const string Activity = """
        WITH activity AS (
            SELECT 'purchase' AS kind, p.id, p.id AS record_id, p.supplier_id, i.barcode,
                   a.name AS label, p.cost AS amount, NULL::uuid AS day_id, NULL::uuid AS movement_id, p.occurred_at
            FROM accounts.purchase p
            JOIN accounts.party a ON (a.branch_id, a.id) = (p.branch_id, p.supplier_id)
            JOIN inventory.piece i ON (i.branch_id, i.id) = (p.branch_id, p.piece_id)
            WHERE p.branch_id = $1
              AND p.occurred_at >= ($2::date::timestamp AT TIME ZONE 'Europe/Istanbul')
              AND p.occurred_at < (($2::date + 1)::timestamp AT TIME ZONE 'Europe/Istanbul')
            UNION ALL
            SELECT 'sale', s.id, s.id, NULL, l.barcode, l.label, l.amount, s.day_id, s.cash_movement_id, s.occurred_at
            FROM sales.sale s
            JOIN cash.register_day d ON (d.branch_id, d.id) = (s.branch_id, s.day_id)
            JOIN LATERAL (
                SELECT min(i.barcode) AS barcode, sum(x.amount) AS amount,
                       CASE WHEN count(*) = 1 THEN min(x.product_name) ELSE count(*) || ' parça' END AS label
                FROM sales.sale_line x JOIN inventory.piece i ON (i.branch_id, i.id) = (x.branch_id, x.piece_id)
                WHERE (x.branch_id, x.sale_id) = (s.branch_id, s.id) HAVING count(*) > 0
            ) l ON true
            WHERE s.branch_id = $1 AND d.business_date = $2 AND NOT s.is_exchange
            UNION ALL
            SELECT 'refund', r.id, r.sale_id, NULL, l.barcode, l.label, l.amount, r.day_id, r.cash_movement_id, r.occurred_at
            FROM sales.refund r
            JOIN sales.sale s ON (s.branch_id, s.id) = (r.branch_id, r.sale_id)
            JOIN cash.register_day d ON (d.branch_id, d.id) = (r.branch_id, r.day_id)
            JOIN LATERAL (
                SELECT min(i.barcode) AS barcode, sum(x.amount) AS amount,
                       CASE WHEN count(*) = 1 THEN min(x.product_name) ELSE count(*) || ' parça' END AS label
                FROM sales.sale_line x JOIN inventory.piece i ON (i.branch_id, i.id) = (x.branch_id, x.piece_id)
                WHERE (x.branch_id, x.sale_id) = (r.branch_id, r.sale_id) HAVING count(*) > 0
            ) l ON true
            WHERE r.branch_id = $1 AND d.business_date = $2 AND NOT s.is_exchange
        )
        """;

    public async Task<StoreDaySnapshot?> ReadAsync(string subject, long branchId, CancellationToken cancel)
    {
        var today = CashClock.BusinessDate(clock.UtcNow());
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancel);
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, branchId, cancel);
        StoreDayPermissions permissions;
        await using (var command = Command(transaction, """
            SELECT can_open_cash, can_write_catalog, can_manage_purchases, can_return_sale
            FROM pricing.branch_membership WHERE subject = $1 AND branch_id = $2
            """, subject, branchId))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            if (!await reader.ReadAsync(cancel))
            {
                return null;
            }
            permissions = new(reader.GetBoolean(0), reader.GetBoolean(1), reader.GetBoolean(2), reader.GetBoolean(3));
        }

        StoreDayTotal purchases, sales, refunds;
        long products, available;
        await using (var command = Command(transaction, Activity + """

            SELECT count(*) FILTER (WHERE kind = 'purchase'), COALESCE(sum(amount) FILTER (WHERE kind = 'purchase'), 0),
                   count(*) FILTER (WHERE kind = 'sale'), COALESCE(sum(amount) FILTER (WHERE kind = 'sale'), 0),
                   count(*) FILTER (WHERE kind = 'refund'), COALESCE(sum(amount) FILTER (WHERE kind = 'refund'), 0),
                   (SELECT count(*) FROM inventory.product WHERE branch_id = $1),
                   (SELECT count(*) FROM inventory.piece WHERE branch_id = $1 AND active_sale_id IS NULL AND NOT supplier_returned)
            FROM activity
            """, branchId, today))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            await reader.ReadAsync(cancel);
            purchases = ReadTotal(reader, 0);
            sales = ReadTotal(reader, 2);
            refunds = ReadTotal(reader, 4);
            products = reader.GetInt64(6);
            available = reader.GetInt64(7);
        }

        var recent = new List<StoreActivity>();
        await using (var command = Command(transaction, Activity + """

            SELECT kind, id, record_id, supplier_id, barcode, label, amount, day_id, movement_id, occurred_at
            FROM activity ORDER BY occurred_at DESC, id DESC LIMIT 10
            """, branchId, today))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            while (await reader.ReadAsync(cancel))
            {
                recent.Add(new(reader.GetString(0), reader.GetGuid(1), reader.GetGuid(2), ReadId(reader, 3),
                    reader.GetString(4), reader.GetString(5), CashAmounts.Format(reader.GetDecimal(6)),
                    ReadId(reader, 7), ReadId(reader, 8), reader.GetFieldValue<DateTimeOffset>(9)));
            }
        }

        var cash = await CashStore.ReadSummaryAsync(transaction, branchId, today, cancel);
        return new(today, purchases, sales, refunds, products, available, cash, permissions, recent);
    }

    private static StoreDayTotal ReadTotal(NpgsqlDataReader reader, int index) =>
        new(reader.GetInt64(index), CashAmounts.Format(reader.GetDecimal(index + 1)));

    private static Guid? ReadId(NpgsqlDataReader reader, int index) => reader.IsDBNull(index) ? null : reader.GetGuid(index);
}

internal sealed record StoreDayTotal(long Count, string Amount);
internal sealed record StoreDayPermissions(bool CanOpenCash, bool CanWriteCatalog, bool CanPurchase, bool CanReadSales);
internal sealed record StoreDaySnapshot(DateOnly BusinessDate, StoreDayTotal Purchases, StoreDayTotal Sales, StoreDayTotal Refunds,
    long ProductCount, long AvailableCount, CashDaySummary? Cash, StoreDayPermissions Permissions, List<StoreActivity> Recent);
internal sealed record StoreActivity(string Kind, Guid Id, Guid RecordId, Guid? SupplierId, string Barcode,
    string Label, string Amount, Guid? DayId, Guid? MovementId, DateTimeOffset OccurredAt);
