using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Management;

internal sealed partial class StoreDayStore
{
    private const string AvailablePieces = "i.branch_id = $1 AND i.sellable";
    private const string SignedEntry = "CASE WHEN e.is_debit THEN e.amount ELSE -e.amount END";

    private static async Task<StockTotals> ReadStockTotalsAsync(NpgsqlTransaction transaction, long branchId, CancellationToken cancel)
    {
        var rows = await ReadRowsAsync(transaction, cancel, $"""
            SELECT count(*), COALESCE(sum(i.physical_grams), 0), COALESCE(sum(i.fine_grams), 0)
            FROM inventory.piece i WHERE {AvailablePieces}
            """, reader => new StockTotals(reader.GetInt64(0), Grams(reader, 1, "F3"), Grams(reader, 2, "F6")), branchId);
        return rows[0];
    }

    private static async Task<StockReport> ReadStockAsync(NpgsqlTransaction transaction, long branchId,
        CancellationToken cancel, object[] values)
    {
        var current = await ReadStockTotalsAsync(transaction, branchId, cancel);
        var movements = await ReadRowsAsync(transaction, cancel, Bounds + """

            SELECT m.kind, i.barcode, p.name, i.physical_grams, i.fine_grams, m.sale_id, COALESCE(s.is_exchange, false),
                   COALESCE(r.purchase_id, l.document_id), a.supplier_id, m.occurred_at, m.count_id, m.transfer_id, m.transfer_source_id::text, m.reason
            FROM inventory.stock_movement m
            JOIN bounds b ON m.branch_id = b.branch_id
            JOIN inventory.piece i ON (i.branch_id, i.id) = (m.branch_id, m.piece_id)
            JOIN inventory.product p ON (p.branch_id, p.id) = (i.branch_id, i.product_id)
            LEFT JOIN sales.sale s ON (s.branch_id, s.id) = (m.branch_id, m.sale_id)
            LEFT JOIN accounts.purchase_return r ON (r.branch_id, r.id) = (m.branch_id, m.purchase_return_id)
            LEFT JOIN accounts.purchase_document_line l
                ON m.kind = 'received' AND (l.branch_id, l.piece_id) = (m.branch_id, m.piece_id)
            LEFT JOIN accounts.purchase a ON (a.branch_id, a.id) = (m.branch_id, COALESCE(r.purchase_id, l.document_id))
            WHERE m.occurred_at >= b.starts_at AND m.occurred_at < b.ends_at
            ORDER BY m.occurred_at DESC, m.piece_id, m.kind, m.sale_id
            """, reader => new StockMovement(reader.GetString(0), reader.GetString(1), reader.GetString(2),
                Grams(reader, 3, "F3"), Grams(reader, 4, "F6"), Id(reader, 5), reader.GetBoolean(6), Id(reader, 7),
                Id(reader, 8), Timestamp(reader, 9), Id(reader, 10), Id(reader, 11), OptionalText(reader, 12), OptionalText(reader, 13)), values);
        var available = await ReadRowsAsync(transaction, cancel, $"""
            SELECT i.barcode, p.name, i.physical_grams, i.fine_grams
            FROM inventory.piece i JOIN inventory.product p ON (p.branch_id, p.id) = (i.branch_id, i.product_id)
            WHERE {AvailablePieces} ORDER BY i.barcode
            """, reader => new StockPieceRow(reader.GetString(0), reader.GetString(1), Grams(reader, 2, "F3"),
                Grams(reader, 3, "F6")), branchId);
        return new(current, movements, available);
    }

    private static async Task<OutstandingBalance> ReadOutstandingAsync(NpgsqlTransaction transaction, long branchId,
        CancellationToken cancel)
    {
        // A credit in one party's account cannot reduce another party's unpaid balance.
        var totals = await ReadRowsAsync(transaction, cancel, $"""
            WITH parties AS (
                SELECT e.party_id, p.kind, e.unit, sum({SignedEntry}) AS balance
                FROM accounts.entry e JOIN accounts.party p ON (p.branch_id, p.id) = (e.branch_id, e.party_id)
                WHERE e.branch_id = $1 GROUP BY e.party_id, p.kind, e.unit
            )
            SELECT COALESCE(sum(balance) FILTER (WHERE kind = 'customer' AND unit = 'TRY'), 0),
                   COALESCE(sum(balance) FILTER (WHERE kind = 'supplier' AND unit = 'TRY'), 0),
                   COALESCE(sum(balance) FILTER (WHERE kind = 'customer' AND unit = 'FINE_GRAM'), 0),
                   COALESCE(sum(balance) FILTER (WHERE kind = 'supplier' AND unit = 'FINE_GRAM'), 0)
            FROM parties WHERE balance > 0
            """, reader => new OutstandingBalance(Money(reader, 0), Money(reader, 1), Grams(reader, 2, "F6"),
                Grams(reader, 3, "F6")), branchId);
        return totals[0];
    }

    private static async Task<AccountReport> ReadAccountsAsync(NpgsqlTransaction transaction, ReportRequest request,
        CancellationToken cancel, object[] values)
    {
        object[] filter = [.. values, request.Party ?? ""];
        var balances = await ReadRowsAsync(transaction, cancel, Bounds + $"""

            SELECT e.party_id, p.name, p.kind, e.unit,
                   COALESCE(sum({SignedEntry}) FILTER (WHERE e.occurred_at < b.starts_at), 0),
                   COALESCE(sum(e.amount) FILTER (WHERE e.occurred_at >= b.starts_at AND e.is_debit), 0),
                   COALESCE(sum(e.amount) FILTER (WHERE e.occurred_at >= b.starts_at AND NOT e.is_debit), 0),
                   sum({SignedEntry})
            FROM accounts.entry e
            JOIN bounds b ON e.branch_id = b.branch_id
            JOIN accounts.party p ON (p.branch_id, p.id) = (e.branch_id, e.party_id)
            WHERE e.occurred_at < b.ends_at AND ($4 = '' OR p.kind = $4)
            GROUP BY e.party_id, p.name, p.kind, e.unit
            HAVING bool_or(e.occurred_at >= b.starts_at) OR sum({SignedEntry}) <> 0
            ORDER BY p.kind, p.name, e.party_id, e.unit
            """, reader =>
            {
                var unit = reader.GetString(3);
                return new AccountBalance(reader.GetGuid(0), reader.GetString(1), reader.GetString(2), unit, Quantity(reader, 4, unit),
                    Quantity(reader, 5, unit), Quantity(reader, 6, unit), Quantity(reader, 7, unit));
            }, filter);
        var movements = await ReadRowsAsync(transaction, cancel, Bounds + """

            SELECT e.id, e.party_id, p.name, p.kind, e.kind, e.unit,
                   CASE WHEN e.is_debit THEN e.amount ELSE 0 END, CASE WHEN NOT e.is_debit THEN e.amount ELSE 0 END,
                   e.sale_id, e.purchase_id, COALESCE(f.day_id, m.day_id), COALESCE(f.cash_movement_id, m.id),
                   f.gold_movement_id, f.amount_try, f.rate, f.rate_source, e.occurred_at, COALESCE(s.is_exchange, false)
            FROM accounts.entry e
            JOIN bounds b ON e.branch_id = b.branch_id
            JOIN accounts.party p ON (p.branch_id, p.id) = (e.branch_id, e.party_id)
            LEFT JOIN accounts.fine_settlement f ON (f.branch_id, f.id) = (e.branch_id, e.fine_settlement_id)
            LEFT JOIN cash.movement m ON (m.branch_id, m.id) = (e.branch_id, e.settlement_id)
            LEFT JOIN sales.sale s ON (s.branch_id, s.id) = (e.branch_id, e.sale_id)
            WHERE e.occurred_at >= b.starts_at AND e.occurred_at < b.ends_at AND ($4 = '' OR p.kind = $4)
            ORDER BY e.occurred_at DESC, e.sequence DESC
            """, reader =>
            {
                var unit = reader.GetString(5);
                return new AccountMovement(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3),
                    reader.GetString(4), unit, Quantity(reader, 6, unit), Quantity(reader, 7, unit), Id(reader, 8), Id(reader, 9),
                    Id(reader, 10), Id(reader, 11), Id(reader, 12), OptionalMoney(reader, 13), OptionalMoney(reader, 14),
                    OptionalText(reader, 15), Timestamp(reader, 16), reader.GetBoolean(17));
            }, filter);
        return new(balances, movements);
    }
}
