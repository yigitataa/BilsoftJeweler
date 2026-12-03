using System.Data;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Sales;

internal sealed class SaleStore(NpgsqlDataSource dataSource, CashStore cash, CashClock clock)
{
    public async Task<SaleResult<SalePermissions>> ReadPermissionsAsync(string subject, long branchId, CancellationToken cancel)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(cancel);
        var permissions = await ScopeAsync(transaction, subject, branchId, cancel);
        return permissions is null ? new("not_found") : new("found", permissions);
    }

    public async Task<SaleResult<SaleDetails>> ReadAsync(string subject, long branchId, Guid saleId, CancellationToken cancel)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancel);
        var permissions = await ScopeAsync(transaction, subject, branchId, cancel);
        if (permissions?.CanReturn != true)
        {
            return new(permissions is null ? "not_found" : "forbidden");
        }

        var sale = await FindSaleAsync(transaction, branchId, saleId, byRequest: false, cancel);
        if (sale is null)
        {
            return new("not_found");
        }

        await using var command = Command(transaction, """
            SELECT r.id, m.day_id, d.business_date, m.occurred_at
            FROM sales.refund r
            JOIN cash.movement m USING (branch_id, id)
            JOIN cash.register_day d ON (d.branch_id, d.id) = (m.branch_id, m.day_id)
            WHERE r.branch_id = $1 AND r.sale_id = $2
            """, branchId, saleId);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        var refund = await reader.ReadAsync(cancel)
            ? new RefundReceipt(reader.GetGuid(0), saleId, sale.Receipt.Amount, reader.GetGuid(1),
                reader.GetFieldValue<DateOnly>(2), reader.GetFieldValue<DateTimeOffset>(3))
            : null;
        return new("found", new(sale.Receipt, refund));
    }

    public Task<SaleResult<SaleReceipt>> SellAsync(string subject, long branchId, SaleInput input, CancellationToken cancel) =>
        WriteAsync<SaleReceipt>(subject, branchId, returning: false, async transaction =>
        {
            var existing = await FindSaleAsync(transaction, branchId, input.RequestId, byRequest: true, cancel);
            if (existing is not null)
            {
                return existing.Actor == subject && existing.Receipt.Barcode == input.Barcode && existing.Amount == input.ExpectedAmount
                    ? new("replayed", existing.Receipt)
                    : new("sale_conflict");
            }

            var match = await InventoryStore.FindByBarcodeAsync(transaction, branchId, input.Barcode, cancel);
            if (match is null)
            {
                return new("not_found");
            }
            if (!match.Piece.Available)
            {
                return new("piece_unavailable");
            }
            if (match.SalePrice != input.ExpectedAmount)
            {
                return new("price_changed");
            }

            var saleId = Guid.NewGuid();
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO sales.sale (branch_id, id, request_id, actor_subject) VALUES ($1, $2, $3, $4);
                """, branchId, saleId, input.RequestId, subject);
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO sales.sale_line (branch_id, sale_id, piece_id, product_name, amount) VALUES ($1, $2, $3, $4, $5);
                """, branchId, saleId, match.PieceId, match.ProductName, match.SalePrice);
            await using var reserve = Command(transaction, """
                UPDATE inventory.piece SET active_sale_id = $3
                WHERE branch_id = $1 AND id = $2 AND active_sale_id IS NULL RETURNING id
                """, branchId, match.PieceId, saleId);
            if (await reserve.ExecuteScalarAsync(cancel) is not long)
            {
                return new("piece_unavailable");
            }

            await AppendStockAsync(transaction, branchId, match.PieceId, saleId, subject, "sold", cancel);
            var payment = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                new(saleId, CommerceCashKind.SaleCash, match.SalePrice, saleId.ToString()), cancel);
            return payment.Status == "created" && payment.Value is { } movement
                ? new("created", new(saleId, match.Piece.Barcode, match.ProductName, movement.Amount,
                    movement.DayId, movement.BusinessDate, movement.OccurredAt))
                : new(payment.Status);
        }, cancel);

    public Task<SaleResult<RefundReceipt>> RefundAsync(string subject, long branchId, Guid saleId, CancellationToken cancel) =>
        WriteAsync<RefundReceipt>(subject, branchId, returning: true, async transaction =>
        {
            var sale = await FindSaleAsync(transaction, branchId, saleId, byRequest: false, cancel);
            if (sale is null)
            {
                return new("not_found");
            }

            var refundId = Guid.NewGuid();
            await using var insert = Command(transaction, """
                INSERT INTO sales.refund (branch_id, id, sale_id, actor_subject) VALUES ($1, $2, $3, $4)
                ON CONFLICT (branch_id, sale_id) DO NOTHING RETURNING id
                """, branchId, refundId, saleId, subject);
            if (await insert.ExecuteScalarAsync(cancel) is not Guid)
            {
                return new("already_refunded");
            }

            await using var restore = Command(transaction, """
                UPDATE inventory.piece SET active_sale_id = NULL
                WHERE branch_id = $1 AND id = $2 AND active_sale_id = $3 RETURNING id
                """, branchId, sale.PieceId, saleId);
            if (await restore.ExecuteScalarAsync(cancel) is not long)
            {
                return new("piece_unavailable");
            }

            await AppendStockAsync(transaction, branchId, sale.PieceId, saleId, subject, "returned", cancel);
            var payment = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                new(refundId, CommerceCashKind.RefundCash, sale.Amount, saleId.ToString()), cancel);
            return payment.Status == "created" && payment.Value is { } movement
                ? new("created", new(refundId, saleId, movement.Amount, movement.DayId, movement.BusinessDate, movement.OccurredAt))
                : new(payment.Status);
        }, cancel);

    private async Task<SaleResult<T>> WriteAsync<T>(string subject, long branchId, bool returning,
        Func<NpgsqlTransaction, Task<SaleResult<T>>> write, CancellationToken cancel) where T : class
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancel);
        var permission = await ScopeAsync(transaction, subject, branchId, cancel);
        if (permission is null || !(returning ? permission.CanReturn : permission.CanSell))
        {
            return new(permission is null ? "not_found" : "forbidden");
        }

        // Serialize replays and stock changes with the cash day, including opening and closing.
        await CashStore.LockBranchAsync(transaction, branchId, cancel);
        var result = await write(transaction);
        if (result.Status == "created")
        {
            await transaction.CommitAsync(cancel);
        }
        return result;
    }

    private Task AppendStockAsync(NpgsqlTransaction transaction, long branchId, long pieceId, Guid saleId,
        string subject, string kind, CancellationToken cancel) =>
        ExecuteAsync(transaction, cancel, """
            INSERT INTO inventory.stock_movement (branch_id, piece_id, sale_id, actor_subject, kind, occurred_at)
            VALUES ($1, $2, $3, $4, $5, $6)
            """, branchId, pieceId, saleId, subject, kind, clock.UtcNow());

    private static async Task<SalePermissions?> ScopeAsync(NpgsqlTransaction transaction, string subject, long branchId,
        CancellationToken cancel)
    {
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, branchId, cancel);
        await using var command = Command(transaction, """
            SELECT can_create_sale, can_return_sale FROM pricing.branch_membership WHERE subject = $1 AND branch_id = $2
            """, subject, branchId);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? new(reader.GetBoolean(0), reader.GetBoolean(1)) : null;
    }

    private static async Task<SaleRow?> FindSaleAsync(NpgsqlTransaction transaction, long branchId, Guid id,
        bool byRequest, CancellationToken cancel)
    {
        var key = byRequest ? "s.request_id" : "s.id";
        await using var command = Command(transaction, $"""
            SELECT s.id, s.actor_subject, l.piece_id, p.barcode, l.product_name, l.amount, m.day_id,
                   d.business_date, m.occurred_at
            FROM sales.sale s
            JOIN sales.sale_line l ON (l.branch_id, l.sale_id) = (s.branch_id, s.id)
            JOIN inventory.piece p ON (p.branch_id, p.id) = (l.branch_id, l.piece_id)
            JOIN cash.movement m ON (m.branch_id, m.id) = (s.branch_id, s.id)
            JOIN cash.register_day d ON (d.branch_id, d.id) = (m.branch_id, m.day_id)
            WHERE s.branch_id = $1 AND {key} = $2
            """, branchId, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        if (!await reader.ReadAsync(cancel))
        {
            return null;
        }

        var amount = reader.GetDecimal(5);
        return new(new(reader.GetGuid(0), reader.GetString(3), reader.GetString(4), CashAmounts.Format(amount),
            reader.GetGuid(6), reader.GetFieldValue<DateOnly>(7), reader.GetFieldValue<DateTimeOffset>(8)),
            reader.GetInt64(2), reader.GetString(1), amount);
    }

    private sealed record SaleRow(SaleReceipt Receipt, long PieceId, string Actor, decimal Amount);
}

internal sealed record SalePermissions(bool CanSell, bool CanReturn);
internal sealed record SaleInput(Guid RequestId, string Barcode, decimal ExpectedAmount);
internal sealed record SaleReceipt(Guid Id, string Barcode, string ProductName, string Amount, Guid CashDayId,
    DateOnly BusinessDate, DateTimeOffset OccurredAt);
internal sealed record RefundReceipt(Guid Id, Guid SaleId, string Amount, Guid CashDayId, DateOnly BusinessDate, DateTimeOffset OccurredAt);
internal sealed record SaleDetails(SaleReceipt Sale, RefundReceipt? Refund);
internal sealed record SaleResult<T>(string Status, T? Value = default) where T : class;
