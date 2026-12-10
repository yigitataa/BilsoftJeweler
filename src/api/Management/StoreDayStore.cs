using System.Data;
using System.Globalization;
using Bilsoft.Kuyumculuk.Api.Cash;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Management;

internal sealed partial class StoreDayStore(NpgsqlDataSource dataSource, CashClock clock)
{
    private const string Bounds = """
        WITH bounds AS (
            SELECT $1::bigint AS branch_id, ($2::date::timestamp AT TIME ZONE 'Europe/Istanbul') AS starts_at,
                   (($3::date + 1)::timestamp AT TIME ZONE 'Europe/Istanbul') AS ends_at
        )
        """;

    // Reduce lines to one row per transaction before reading payments or combining transaction types.
    private const string SaleActivity = """
        SELECT CASE WHEN r.id IS NULL THEN 'sale' ELSE 'refund' END AS kind,
               COALESCE(r.id, s.id) AS id, s.id AS record_id, NULL::uuid AS supplier_id,
               l.barcode, l.label, l.amount, COALESCE(r.day_id, s.day_id) AS day_id,
               CASE WHEN r.id IS NULL THEN s.cash_movement_id ELSE COALESCE(r.cash_movement_id, r.card_movement_id) END AS movement_id,
               COALESCE(r.occurred_at, s.occurred_at) AS occurred_at, l.line_count, s.is_exchange
        FROM (
            SELECT s.branch_id, s.id, NULL::uuid AS refund_id
            FROM sales.sale s JOIN bounds b ON s.branch_id = b.branch_id
            WHERE s.occurred_at >= b.starts_at AND s.occurred_at < b.ends_at
            UNION ALL
            SELECT r.branch_id, r.sale_id, r.id
            FROM sales.refund r JOIN bounds b ON r.branch_id = b.branch_id
            WHERE r.occurred_at >= b.starts_at AND r.occurred_at < b.ends_at
        ) event
        JOIN sales.sale s ON (s.branch_id, s.id) = (event.branch_id, event.id)
        LEFT JOIN sales.refund r ON (r.branch_id, r.id) = (event.branch_id, event.refund_id)
        JOIN LATERAL (
            SELECT min(i.barcode) AS barcode, sum(x.amount) AS amount, count(*) AS line_count,
                   CASE WHEN count(*) = 1 THEN min(x.product_name) ELSE count(*) || ' parça' END AS label
            FROM sales.sale_line x JOIN inventory.piece i ON (i.branch_id, i.id) = (x.branch_id, x.piece_id)
            WHERE (x.branch_id, x.sale_id) = (s.branch_id, s.id) HAVING count(*) > 0
        ) l ON true
        """;

    private const string PurchaseActivity = """
        SELECT 'purchase' AS kind, p.id, p.id AS record_id, p.supplier_id, i.barcode, a.name AS label, p.cost AS amount,
               m.day_id, p.cash_movement_id AS movement_id, p.occurred_at, lines.line_count, false AS is_exchange
        FROM accounts.purchase p
        JOIN bounds b ON p.branch_id = b.branch_id
        JOIN accounts.party a ON (a.branch_id, a.id) = (p.branch_id, p.supplier_id)
        JOIN inventory.piece i ON (i.branch_id, i.id) = (p.branch_id, p.piece_id)
        LEFT JOIN cash.movement m ON (m.branch_id, m.id) = (p.branch_id, p.cash_movement_id)
        CROSS JOIN LATERAL (
            SELECT greatest(count(*), 1) AS line_count FROM accounts.purchase_document_line l
            WHERE (l.branch_id, l.document_id) = (p.branch_id, p.id)
        ) lines
        WHERE p.occurred_at >= b.starts_at AND p.occurred_at < b.ends_at
        UNION ALL
        SELECT 'supplier_return', r.id, p.id, p.supplier_id, i.barcode, a.name, l.cost,
               NULL, NULL, r.occurred_at, 1, false
        FROM accounts.purchase_return r
        JOIN bounds b ON r.branch_id = b.branch_id
        JOIN accounts.purchase p ON (p.branch_id, p.id) = (r.branch_id, r.purchase_id)
        JOIN accounts.party a ON (a.branch_id, a.id) = (p.branch_id, p.supplier_id)
        JOIN accounts.purchase_document_line l ON (l.branch_id, l.document_id, l.id) = (r.branch_id, r.purchase_id, r.line_id)
        JOIN inventory.piece i ON (i.branch_id, i.id) = (r.branch_id, r.piece_id)
        WHERE r.occurred_at >= b.starts_at AND r.occurred_at < b.ends_at
        """;

    private const string AdditionalActivity = """
        SELECT 'cash_movement' AS kind, m.id, m.id AS record_id, NULL::uuid AS supplier_id,
               '' AS barcode, m.reason AS label, m.amount, m.day_id, m.id AS movement_id, m.occurred_at,
               1::bigint AS line_count, false AS is_exchange
        FROM cash.movement m JOIN bounds b ON m.branch_id = b.branch_id
        WHERE m.kind IN ('cash_in', 'cash_out', 'expense', 'card_in', 'customer_collection',
                         'supplier_payment', 'fx_buy', 'fx_sell', 'fine_payment',
                         'repair_fee', 'order_deposit', 'order_balance', 'order_deposit_refund')
          AND m.occurred_at >= b.starts_at AND m.occurred_at < b.ends_at
        UNION ALL
        SELECT 'stock_received', i.request_id, i.request_id, NULL, i.barcode, p.name, 0, NULL, NULL, m.occurred_at,
               1, false
        FROM inventory.stock_movement m JOIN bounds b ON m.branch_id = b.branch_id
        JOIN inventory.piece i ON (i.branch_id, i.id) = (m.branch_id, m.piece_id)
        JOIN inventory.product p ON (p.branch_id, p.id) = (i.branch_id, i.product_id)
        WHERE m.kind = 'received' AND m.occurred_at >= b.starts_at AND m.occurred_at < b.ends_at
          AND NOT EXISTS (SELECT FROM accounts.purchase_document_line l WHERE (l.branch_id, l.piece_id) = (i.branch_id, i.id))
        UNION ALL
        SELECT 'gold_movement', m.id, m.id, NULL, '', m.reason, 0, NULL, NULL, m.occurred_at, 1, false
        FROM gold.movement m JOIN bounds b ON m.branch_id = b.branch_id
        JOIN gold.receipt r ON (r.branch_id, r.id) = (m.branch_id, m.receipt_id)
        WHERE (m.kind IN ('withdrawn', 'supplier_payment', 'conversion_out') OR (m.kind = 'received' AND r.sale_id IS NULL))
          AND m.occurred_at >= b.starts_at AND m.occurred_at < b.ends_at
        """;

    public DateOnly Today => CashClock.BusinessDate(clock.UtcNow());

    public Task<StoreDaySnapshot?> ReadAsync(string subject, long branchId, CancellationToken cancel) =>
        InBranchAsync<StoreDaySnapshot>(subject, branchId, async (transaction, permissions) =>
        {
            var today = Today;
            var values = new object[] { branchId, today, today };
            var activity = Bounds + ", activity AS (" + SaleActivity + " UNION ALL " + PurchaseActivity + ")";
            var totals = await ReadRowsAsync(transaction, cancel, activity + """

                SELECT kind, count(*), sum(amount), sum(line_count)::bigint
                FROM activity GROUP BY kind
                """, reader => (Kind: reader.GetString(0), Count: reader.GetInt64(1), Amount: reader.GetDecimal(2),
                    Lines: reader.GetInt64(3)), values);
            StoreDayTotal Total(string kind)
            {
                var row = totals.Find(row => row.Kind == kind);
                return ToTotal(row.Count, row.Amount, row.Lines);
            }

            var sales = Total("sale");
            var refunds = Total("refund");
            var net = totals.Where(row => row.Kind is "sale" or "refund")
                .Sum(row => row.Kind == "sale" ? row.Amount : -row.Amount);
            var recent = await ReadRowsAsync(transaction, cancel, activity + " SELECT * FROM (SELECT * FROM activity UNION ALL " +
                AdditionalActivity + """
                ) recent ORDER BY occurred_at DESC, id DESC LIMIT 10
                """, ReadActivity, values);
            var products = await ReadRowsAsync(transaction, cancel,
                "SELECT count(*) FROM inventory.product WHERE branch_id = $1", reader => reader.GetInt64(0), branchId);
            var stock = await ReadStockTotalsAsync(transaction, branchId, cancel);
            var cash = await CashStore.ReadSummaryAsync(transaction, branchId, today, cancel);
            var balances = await ReadOutstandingAsync(transaction, branchId, cancel);
            var custody = await ReadCustodyAsync(transaction, branchId, cancel);
            var documents = await ReadRowsAsync(transaction, cancel, """
                SELECT id, sale_id, kind, state, updated_at FROM documents.outgoing
                WHERE branch_id = $1 AND state IN ('draft', 'uncertain', 'failed')
                ORDER BY updated_at DESC, id
                """, reader => new PendingDocument(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3),
                    Timestamp(reader, 4)), branchId);

            return new(today, Total("purchase"), sales, refunds, CashAmounts.Format(net), products[0], stock.Count,
                cash, permissions, recent, balances, custody, documents);
        }, cancel);

    public Task<ReportSnapshot?> ReadReportAsync(string subject, long branchId, ReportRequest request, CancellationToken cancel) =>
        InBranchAsync<ReportSnapshot>(subject, branchId, async (transaction, permissions) =>
        {
            var values = new object[] { branchId, request.From, request.To };
            object report = request.Kind switch
            {
                "sales" => await ReadSalesAsync(transaction, cancel, values),
                "purchases" => await ReadPurchasesAsync(transaction, cancel, values),
                "stock" => await ReadStockAsync(transaction, branchId, cancel, values),
                "cash" => await ReadCashAsync(transaction, branchId, request, cancel, values),
                "accounts" => await ReadAccountsAsync(transaction, request, cancel, values),
                _ => throw new InvalidOperationException("Unknown report kind.")
            };
            return new(request.Kind, request.Period, request.From, request.To, Today, request.Party, report);
        }, cancel);

    private async Task<T?> InBranchAsync<T>(string subject, long branchId,
        Func<NpgsqlTransaction, StoreDayPermissions, Task<T>> read, CancellationToken cancel) where T : class
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancel);
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, branchId, cancel);
        var members = await ReadRowsAsync(transaction, cancel, """
            SELECT can_open_cash, can_write_catalog, can_manage_purchases, can_return_sale
            FROM pricing.branch_membership WHERE subject = $1 AND branch_id = $2
            """, reader => new StoreDayPermissions(reader.GetBoolean(0), reader.GetBoolean(1), reader.GetBoolean(2),
                reader.GetBoolean(3)), subject, branchId);
        return members.Count == 0 ? null : await read(transaction, members[0]);
    }

    private static async Task<SalesReport> ReadSalesAsync(NpgsqlTransaction transaction, CancellationToken cancel, object[] values)
    {
        var rows = await ReadActivityAsync(transaction, cancel, SaleActivity, values);
        var (sales, salesAmount) = SumActivity(rows, "sale");
        var (refunds, refundAmount) = SumActivity(rows, "refund");
        return new(sales, refunds, CashAmounts.Format(salesAmount - refundAmount), rows);
    }

    private static async Task<PurchaseReport> ReadPurchasesAsync(NpgsqlTransaction transaction, CancellationToken cancel, object[] values)
    {
        var rows = await ReadActivityAsync(transaction, cancel, PurchaseActivity, values);
        var (purchases, purchaseAmount) = SumActivity(rows, "purchase");
        var (returns, returnAmount) = SumActivity(rows, "supplier_return");
        return new(purchases, returns, CashAmounts.Format(purchaseAmount - returnAmount), rows);
    }

    private static Task<List<StoreActivity>> ReadActivityAsync(NpgsqlTransaction transaction, CancellationToken cancel,
        string sql, object[] values) => ReadRowsAsync(transaction, cancel, Bounds + " SELECT * FROM (" + sql + """
        ) activity ORDER BY occurred_at DESC, id DESC
        """, ReadActivity, values);

    private static (StoreDayTotal Total, decimal Amount) SumActivity(List<StoreActivity> rows, string kind)
    {
        var matching = rows.Where(row => row.Kind == kind).ToList();
        var amount = matching.Sum(row => decimal.Parse(row.Amount, CultureInfo.InvariantCulture));
        return (ToTotal(matching.Count, amount, matching.Sum(row => row.LineCount)), amount);
    }

    private static StoreDayTotal ToTotal(long count, decimal amount, long lineCount) =>
        new(count, CashAmounts.Format(amount), lineCount);

    private static StoreActivity ReadActivity(NpgsqlDataReader reader) => new(reader.GetString(0), reader.GetGuid(1),
        reader.GetGuid(2), Id(reader, 3), reader.GetString(4), reader.GetString(5), Money(reader, 6), Id(reader, 7),
        Id(reader, 8), Timestamp(reader, 9), reader.GetInt64(10), reader.GetBoolean(11));

    private static async Task<List<T>> ReadRowsAsync<T>(NpgsqlTransaction transaction, CancellationToken cancel,
        string sql, Func<NpgsqlDataReader, T> read, params object[] values)
    {
        var rows = new List<T>();
        await using var command = Command(transaction, sql, values);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        while (await reader.ReadAsync(cancel))
        {
            rows.Add(read(reader));
        }
        return rows;
    }

    private static Guid? Id(NpgsqlDataReader reader, int index) => reader.IsDBNull(index) ? null : reader.GetGuid(index);
    private static DateTimeOffset Timestamp(NpgsqlDataReader reader, int index) => reader.GetFieldValue<DateTimeOffset>(index);
    private static string Money(NpgsqlDataReader reader, int index) => CashAmounts.Format(reader.GetDecimal(index));
    private static string? OptionalMoney(NpgsqlDataReader reader, int index) => reader.IsDBNull(index) ? null : Money(reader, index);
    private static string? OptionalText(NpgsqlDataReader reader, int index) => reader.IsDBNull(index) ? null : reader.GetString(index);
    private static string Quantity(NpgsqlDataReader reader, int index, string unit) =>
        unit == "FINE_GRAM" ? Grams(reader, index, "F6") : Money(reader, index);
    private static string Grams(NpgsqlDataReader reader, int index, string format) =>
        reader.GetDecimal(index).ToString(format, CultureInfo.InvariantCulture);
}

internal sealed record StoreDayTotal(long Count, string Amount, long LineCount);
internal sealed record StoreDayPermissions(bool CanOpenCash, bool CanWriteCatalog, bool CanPurchase, bool CanReadSales);
internal sealed record StoreDaySnapshot(DateOnly BusinessDate, StoreDayTotal Purchases, StoreDayTotal Sales, StoreDayTotal Refunds,
    string NetSales, long ProductCount, long AvailableCount, CashDaySummary? Cash, StoreDayPermissions Permissions,
    List<StoreActivity> Recent, OutstandingBalance Outstanding, CustodyBalance Custody, List<PendingDocument> PendingDocuments);
internal sealed record StoreActivity(string Kind, Guid Id, Guid RecordId, Guid? SupplierId, string Barcode,
    string Label, string Amount, Guid? DayId, Guid? MovementId, DateTimeOffset OccurredAt, long LineCount, bool IsExchange);
