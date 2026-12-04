using System.Data;
using System.Text.Json.Serialization;
using Bilsoft.Kuyumculuk.Api.Accounts;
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

        if (sale.IsExchange)
        {
            return new("exchange_sale");
        }

        RefundReceipt? refund = null;
        await using (var command = Command(transaction, """
            SELECT r.id, r.day_id, d.business_date, r.occurred_at, r.cash_amount
            FROM sales.refund r JOIN cash.register_day d ON (d.branch_id, d.id) = (r.branch_id, r.day_id)
            WHERE r.branch_id = $1 AND r.sale_id = $2
            """, branchId, saleId))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            if (await reader.ReadAsync(cancel))
            {
                refund = new(reader.GetGuid(0), saleId, CashAmounts.Format(reader.GetDecimal(4)), reader.GetGuid(1),
                    reader.GetFieldValue<DateOnly>(2), reader.GetFieldValue<DateTimeOffset>(3));
            }
        }

        SaleBalance? balance = null;
        if (sale.Receipt.CustomerId is not null && refund is null)
        {
            var due = await AccountStore.ReadDueAsync(transaction, branchId, saleId, sale: true, cancel);
            balance = new(CashAmounts.Format(due), CashAmounts.Format(sale.Amount - due));
        }
        return new("found", new(sale.Receipt, refund, balance));
    }

    public Task<SaleResult<SaleReceipt>> SellAsync(string subject, long branchId, SaleInput input, CancellationToken cancel) =>
        WriteAsync<SaleReceipt>(subject, branchId, returning: false, async transaction =>
        {
            var existing = await FindSaleAsync(transaction, branchId, input.RequestId, byRequest: true, cancel);
            if (existing is not null)
            {
                return !existing.IsExchange && existing.Actor == subject && existing.Receipt.Barcode == input.Barcode &&
                    existing.Amount == input.ExpectedAmount && existing.Receipt.CustomerId == input.CustomerId &&
                    existing.CashAmount == input.CashAmount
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

            if (input.CustomerId is { } customerId &&
                (await AccountStore.FindPartyAsync(transaction, branchId, customerId, cancel))?.Kind != "customer")
            {
                return new("not_found");
            }

            var now = clock.UtcNow();
            var cashDay = await CashStore.RequireOpenDayAsync(transaction, branchId, now, cancel);
            if (cashDay.Value is not { } day)
            {
                return new(cashDay.Status);
            }

            var saleId = Guid.NewGuid();
            if (!await StageSaleAsync(transaction, branchId, subject, saleId, input, match, day, now, exchange: false, cancel))
            {
                return new("piece_unavailable");
            }

            if (input.CashAmount > 0)
            {
                var payment = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                    new(saleId, CommerceCashKind.SaleCash, input.CashAmount, saleId.ToString()), cancel, now);
                if (payment.Status != "created")
                {
                    return new(payment.Status);
                }
            }

            var due = match.SalePrice - input.CashAmount;
            if (input.CustomerId is { } partyId && due > 0)
            {
                await AccountStore.AppendAsync(transaction, branchId, subject, now,
                    new(saleId, partyId, "sale", "TRY", due, true, SaleId: saleId), cancel);
            }

            return new("created", new(saleId, match.Piece.Barcode, match.ProductName, CashAmounts.Format(match.SalePrice),
                day.Id, day.BusinessDate, now, input.CustomerId, CashAmounts.Format(input.CashAmount)));
        }, cancel);

    public Task<SaleResult<RefundReceipt>> RefundAsync(string subject, long branchId, Guid saleId, CancellationToken cancel) =>
        WriteAsync<RefundReceipt>(subject, branchId, returning: true, async transaction =>
        {
            var sale = await FindSaleAsync(transaction, branchId, saleId, byRequest: false, cancel);
            if (sale is null)
            {
                return new("not_found");
            }

            if (sale.IsExchange)
            {
                return new("exchange_sale");
            }

            await using var previous = Command(transaction, """
                SELECT id FROM sales.refund WHERE branch_id = $1 AND sale_id = $2
                """, branchId, saleId);
            if (await previous.ExecuteScalarAsync(cancel) is Guid)
            {
                return new("already_refunded");
            }

            var due = sale.Receipt.CustomerId is null ? 0 :
                await AccountStore.ReadDueAsync(transaction, branchId, saleId, sale: true, cancel);
            var cashAmount = sale.Amount - due;
            var now = clock.UtcNow();
            var cashDay = await CashStore.RequireOpenDayAsync(transaction, branchId, now, cancel);
            if (cashDay.Value is not { } day)
            {
                return new(cashDay.Status);
            }

            var refundId = Guid.NewGuid();
            if (!await StageRefundAsync(transaction, branchId, subject, new(refundId, saleId, sale.PieceId, day.Id, cashAmount, now), cancel))
            {
                return new("piece_unavailable");
            }

            if (cashAmount > 0)
            {
                var payment = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                    new(refundId, CommerceCashKind.RefundCash, cashAmount, saleId.ToString()), cancel, now);
                if (payment.Status != "created")
                {
                    return new(payment.Status);
                }
            }

            if (sale.Receipt.CustomerId is { } partyId && due > 0)
            {
                await AccountStore.AppendAsync(transaction, branchId, subject, now,
                    new(refundId, partyId, "refund", "TRY", due, false, SaleId: saleId, RefundId: refundId), cancel);
            }

            return new("created", new(refundId, saleId, CashAmounts.Format(cashAmount), day.Id, day.BusinessDate, now));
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

    internal static async Task<bool> StageSaleAsync(NpgsqlTransaction transaction, long branchId, string subject, Guid saleId,
        SaleInput input, InventoryMatch match, CommerceCashDay day, DateTimeOffset now, bool exchange, CancellationToken cancel)
    {
        await ExecuteAsync(transaction, cancel, """
            INSERT INTO sales.sale
                (branch_id, id, request_id, actor_subject, customer_id, cash_amount, cash_movement_id, day_id, occurred_at, is_exchange)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            """, branchId, saleId, input.RequestId, subject, OptionalId(input.CustomerId), input.CashAmount,
            OptionalId(input.CashAmount > 0 ? saleId : null), day.Id, now, exchange);
        await ExecuteAsync(transaction, cancel, """
            INSERT INTO sales.sale_line (branch_id, sale_id, piece_id, product_name, amount) VALUES ($1, $2, $3, $4, $5)
            """, branchId, saleId, match.PieceId, match.ProductName, match.SalePrice);
        await using var reserve = Command(transaction, """
            UPDATE inventory.piece SET active_sale_id = $3
            WHERE branch_id = $1 AND id = $2 AND active_sale_id IS NULL RETURNING id
            """, branchId, match.PieceId, saleId);
        if (await reserve.ExecuteScalarAsync(cancel) is not long)
        {
            return false;
        }

        await AppendStockAsync(transaction, branchId, match.PieceId, saleId, subject, "sold", now, cancel);
        return true;
    }

    internal static async Task<bool> StageRefundAsync(NpgsqlTransaction transaction, long branchId, string subject, RefundInput input,
        CancellationToken cancel)
    {
        await ExecuteAsync(transaction, cancel, """
            INSERT INTO sales.refund
                (branch_id, id, sale_id, actor_subject, cash_amount, cash_movement_id, day_id, occurred_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            """, branchId, input.Id, input.SaleId, subject, input.CashAmount,
            OptionalId(input.CashAmount > 0 ? input.Id : null), input.DayId, input.OccurredAt);

        await using var restore = Command(transaction, """
            UPDATE inventory.piece SET active_sale_id = NULL
            WHERE branch_id = $1 AND id = $2 AND active_sale_id = $3 RETURNING id
            """, branchId, input.PieceId, input.SaleId);
        if (await restore.ExecuteScalarAsync(cancel) is not long)
        {
            return false;
        }

        await AppendStockAsync(transaction, branchId, input.PieceId, input.SaleId, subject, "returned", input.OccurredAt, cancel);
        return true;
    }

    private static Task AppendStockAsync(NpgsqlTransaction transaction, long branchId, long pieceId, Guid saleId,
        string subject, string kind, DateTimeOffset now, CancellationToken cancel) =>
        ExecuteAsync(transaction, cancel, """
            INSERT INTO inventory.stock_movement (branch_id, piece_id, sale_id, actor_subject, kind, occurred_at)
            VALUES ($1, $2, $3, $4, $5, $6)
            """, branchId, pieceId, saleId, subject, kind, now);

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
            SELECT s.id, s.actor_subject, l.piece_id, p.barcode, l.product_name, l.amount, s.day_id,
                   d.business_date, s.occurred_at, s.customer_id, s.cash_amount, s.is_exchange
            FROM sales.sale s
            JOIN sales.sale_line l ON (l.branch_id, l.sale_id) = (s.branch_id, s.id)
            JOIN inventory.piece p ON (p.branch_id, p.id) = (l.branch_id, l.piece_id)
            JOIN cash.register_day d ON (d.branch_id, d.id) = (s.branch_id, s.day_id)
            WHERE s.branch_id = $1 AND {key} = $2
            """, branchId, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        if (!await reader.ReadAsync(cancel))
        {
            return null;
        }

        var amount = reader.GetDecimal(5);
        var cashAmount = reader.GetDecimal(10);
        return new(new(reader.GetGuid(0), reader.GetString(3), reader.GetString(4), CashAmounts.Format(amount),
            reader.GetGuid(6), reader.GetFieldValue<DateOnly>(7), reader.GetFieldValue<DateTimeOffset>(8),
            reader.IsDBNull(9) ? null : reader.GetGuid(9), CashAmounts.Format(cashAmount)),
            reader.GetInt64(2), reader.GetString(1), amount, cashAmount, reader.GetBoolean(11));
    }

    private sealed record SaleRow(SaleReceipt Receipt, long PieceId, string Actor, decimal Amount, decimal CashAmount, bool IsExchange);
}

internal sealed record SalePermissions(bool CanSell, bool CanReturn);
internal sealed record SaleInput(Guid RequestId, string Barcode, decimal ExpectedAmount, Guid? CustomerId, decimal CashAmount);
internal sealed record SaleReceipt(Guid Id, string Barcode, string ProductName, string Amount, Guid CashDayId,
    DateOnly BusinessDate, DateTimeOffset OccurredAt, Guid? CustomerId, string CashAmount);
internal sealed record RefundInput(Guid Id, Guid SaleId, long PieceId, Guid DayId, decimal CashAmount, DateTimeOffset OccurredAt);
internal sealed record RefundReceipt(Guid Id, Guid SaleId, string Amount, Guid CashDayId, DateOnly BusinessDate, DateTimeOffset OccurredAt);
internal sealed record SaleDetails(SaleReceipt Sale, RefundReceipt? Refund,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] SaleBalance? Balance);
internal sealed record SaleBalance(string Due, string RefundableCash);
internal sealed record SaleResult<T>(string Status, T? Value = default) where T : class;
