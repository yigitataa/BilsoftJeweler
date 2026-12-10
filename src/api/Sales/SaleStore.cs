using System.Data;
using System.Text.Json.Serialization;
using Bilsoft.Kuyumculuk.Api.Accounts;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Bilsoft.Kuyumculuk.Api.Payments;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Sales;

internal sealed class SaleStore(NpgsqlDataSource dataSource, CashStore cash, CashClock clock, PaymentStore payments)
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

        var refund = (await FindRefundAsync(transaction, branchId, saleId, cancel))?.Receipt;
        SaleBalance? balance = null;
        if (refund is null && (sale.Receipt.CustomerId is not null || sale.Receipt.Payments is not null))
        {
            var due = sale.Receipt.CustomerId is null ? 0 :
                await AccountStore.ReadDueAsync(transaction, branchId, saleId, sale: true, cancel);
            balance = new(CashAmounts.Format(due), CashAmounts.Format(RefundableCash(sale, due)));
        }
        return new("found", new(sale.Receipt, refund, balance));
    }

    internal static async Task<SaleReceipt?> ReadReceiptAsync(NpgsqlTransaction transaction, long branchId, Guid saleId,
        CancellationToken cancel)
    {
        var sale = await FindSaleAsync(transaction, branchId, saleId, byRequest: false, cancel);
        return sale is { IsExchange: false } ? sale.Receipt : null;
    }

    public async Task<SaleResult<SalePaymentQuote>> QuotePaymentsAsync(string subject, long branchId, decimal total,
        Guid? customerId, SalePaymentInput input, CancellationToken cancel)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancel);
        var permissions = await ScopeAsync(transaction, subject, branchId, cancel);
        if (permissions?.CanSell != true)
        {
            return new(permissions is null ? "not_found" : "forbidden");
        }
        if (customerId is { } id && (await AccountStore.FindPartyAsync(transaction, branchId, id, cancel))?.Kind != "customer")
        {
            return new("not_found");
        }
        var result = await payments.QuoteSaleAsync(transaction, branchId, total, customerId is not null, input, cancel);
        return new(result.Status, result.Value);
    }

    public Task<SaleResult<SaleReceipt>> SellAsync(string subject, long branchId, BasketInput input, CancellationToken cancel) =>
        WriteAsync<SaleReceipt>(subject, branchId, returning: false, async transaction =>
        {
            var fingerprint = input.Payments is null ? null : PaymentStore.SaleRequestFingerprint(input.Payments);
            var existing = await FindSaleAsync(transaction, branchId, input.RequestId, byRequest: true, cancel);
            if (existing is not null)
            {
                return !existing.IsExchange && existing.Actor == subject && existing.Receipt.CustomerId == input.CustomerId &&
                    existing.PaymentRequest == fingerprint &&
                    (fingerprint is not null || existing.CashAmount == input.CashAmount) && existing.Lines.Count == input.Lines.Count &&
                    existing.Lines.All(line => input.Lines.TryGetValue(line.Receipt.Barcode, out var amount) && amount == line.Amount)
                    ? new("replayed", existing.Receipt)
                    : new("sale_conflict");
            }

            var matches = new List<InventoryMatch>();
            foreach (var (barcode, expected) in input.Lines.OrderBy(line => line.Key, StringComparer.Ordinal))
            {
                var match = await InventoryStore.FindByBarcodeAsync(transaction, branchId, barcode, cancel);
                if (match is null)
                {
                    return new("not_found");
                }
                if (!match.Piece.Available)
                {
                    return new("piece_unavailable");
                }
                if (match.SalePrice != expected)
                {
                    return new("price_changed");
                }
                matches.Add(match);
            }

            if (input.CustomerId is { } customerId &&
                (await AccountStore.FindPartyAsync(transaction, branchId, customerId, cancel))?.Kind != "customer")
            {
                return new("not_found");
            }

            var total = matches.Sum(match => match.SalePrice);
            var cashAmount = input.CashAmount;
            var due = total - cashAmount;
            List<PaymentLine>? paymentLines = null;
            if (input.Payments is { } draft)
            {
                var quote = await payments.QuoteSaleAsync(transaction, branchId, total, input.CustomerId is not null, draft, cancel);
                if (quote.Value is not { } value)
                {
                    return new(quote.Status);
                }
                paymentLines = value.Payments;
                cashAmount = PaymentStore.TotalFor(paymentLines, "cash");
                due = PaymentStore.Lira(value.Due);
            }

            var now = clock.UtcNow();
            var cashDay = await CashStore.RequireOpenDayAsync(transaction, branchId, now, cancel);
            if (cashDay.Value is not { } day)
            {
                return new(cashDay.Status);
            }

            var saleId = Guid.NewGuid();
            if (!await StageSaleAsync(transaction, branchId, subject, saleId, input.RequestId, input.CustomerId,
                cashAmount, matches, day, now, exchange: false, cancel, fingerprint))
            {
                return new("piece_unavailable");
            }

            if (cashAmount > 0)
            {
                var payment = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                    new(saleId, CommerceCashKind.SaleCash, cashAmount, saleId.ToString()), cancel, now);
                if (payment.Status != "created")
                {
                    return new(payment.Status);
                }
            }

            if (paymentLines is not null)
            {
                var recorded = await payments.WriteSalePaymentsAsync(transaction, branchId, subject, saleId, day.Id, now,
                    paymentLines, cancel);
                if (recorded.Value is not { } saved)
                {
                    return new(recorded.Status);
                }
                paymentLines = saved;
            }
            if (input.CustomerId is { } partyId && due > 0)
            {
                await AccountStore.AppendAsync(transaction, branchId, subject, now,
                    new(saleId, partyId, "sale", "TRY", due, true, SaleId: saleId), cancel);
            }

            var lines = matches.Select(match => new SaleLineReceipt(match.Piece.Barcode, match.ProductName,
                CashAmounts.Format(match.SalePrice))).ToList();
            return new("created", new(saleId, lines[0].Barcode, lines[0].ProductName, CashAmounts.Format(total),
                day.Id, day.BusinessDate, now, input.CustomerId, CashAmounts.Format(cashAmount), lines, paymentLines));
        }, cancel);

    public Task<SaleResult<RefundReceipt>> RefundAsync(string subject, long branchId, Guid saleId, bool posRefundApproved, CancellationToken cancel) =>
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

            var paymentLines = sale.Receipt.Payments;
            var hasCard = paymentLines?.Any(line => line.Method == "card") == true;
            var previous = await FindRefundAsync(transaction, branchId, saleId, cancel);
            if (previous is not null)
            {
                return paymentLines is not null && previous.Actor == subject && (!hasCard || posRefundApproved)
                    ? new("replayed", previous.Receipt) : new("already_refunded");
            }
            if (hasCard && !posRefundApproved)
            {
                return new("pos_refund_required");
            }

            var due = sale.Receipt.CustomerId is null ? 0 :
                await AccountStore.ReadDueAsync(transaction, branchId, saleId, sale: true, cancel);
            var cashAmount = RefundableCash(sale, due);
            var now = clock.UtcNow();
            var cashDay = await CashStore.RequireOpenDayAsync(transaction, branchId, now, cancel);
            if (cashDay.Value is not { } day)
            {
                return new(cashDay.Status);
            }

            if (paymentLines is not null)
            {
                if (cashAmount > 0 && await CashStore.AvailableCashAsync(transaction, branchId, day.Id, cancel) < cashAmount)
                {
                    return new("insufficient_cash");
                }
                foreach (var group in paymentLines.Where(line => line.Method == "fx").GroupBy(line => line.Unit))
                {
                    if (await PaymentStore.CurrencyBalanceAsync(transaction, branchId, group.Key, cancel) <
                        group.Sum(line => PaymentStore.Lira(line.Quantity)))
                    {
                        return new("insufficient_currency");
                    }
                }
            }

            var refundId = Guid.NewGuid();
            Guid? cardId = hasCard ? Guid.NewGuid() : null;
            if (!await StageRefundAsync(transaction, branchId, subject, refundId, saleId,
                sale.Lines.Select(line => line.PieceId), day.Id, cashAmount, now, cancel, cardId))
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

            if (paymentLines is not null)
            {
                var status = await payments.ReverseSalePaymentsAsync(transaction, branchId, subject, saleId, refundId,
                    day.Id, cardId, now, paymentLines, cancel);
                if (status != "created")
                {
                    return new(status);
                }
            }

            if (sale.Receipt.CustomerId is { } partyId && due > 0)
            {
                await AccountStore.AppendAsync(transaction, branchId, subject, now,
                    new(refundId, partyId, "refund", "TRY", due, false, SaleId: saleId, RefundId: refundId), cancel);
            }

            return new("created", new(refundId, saleId, CashAmounts.Format(cashAmount), day.Id, day.BusinessDate, now, cardId));
        }, cancel);

    private static decimal RefundableCash(SaleRow sale, decimal due) =>
        sale.Receipt.Payments is { } lines
            ? sale.CashAmount + (sale.Amount - lines.Sum(line => PaymentStore.Lira(line.AmountTry)) - due)
            : sale.Amount - due;

    private static async Task<RefundRow?> FindRefundAsync(NpgsqlTransaction transaction, long branchId, Guid saleId,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT r.id, r.day_id, d.business_date, r.occurred_at, r.cash_amount, r.card_movement_id, r.actor_subject
            FROM sales.refund r JOIN cash.register_day d ON (d.branch_id, d.id) = (r.branch_id, r.day_id)
            WHERE r.branch_id = $1 AND r.sale_id = $2
            """, branchId, saleId);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel)
            ? new(new(reader.GetGuid(0), saleId, CashAmounts.Format(reader.GetDecimal(4)), reader.GetGuid(1),
                reader.GetFieldValue<DateOnly>(2), reader.GetFieldValue<DateTimeOffset>(3),
                reader.IsDBNull(5) ? null : reader.GetGuid(5)), reader.GetString(6))
            : null;
    }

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

    internal static Task<bool> StageSaleAsync(NpgsqlTransaction transaction, long branchId, string subject, Guid saleId,
        SaleInput input, InventoryMatch match, CommerceCashDay day, DateTimeOffset now, bool exchange, CancellationToken cancel) =>
        StageSaleAsync(transaction, branchId, subject, saleId, input.RequestId, input.CustomerId, input.CashAmount,
            [match], day, now, exchange, cancel);

    private static async Task<bool> StageSaleAsync(NpgsqlTransaction transaction, long branchId, string subject, Guid saleId,
        Guid requestId, Guid? customerId, decimal cashAmount, IReadOnlyList<InventoryMatch> matches,
        CommerceCashDay day, DateTimeOffset now, bool exchange, CancellationToken cancel, string? paymentRequest = null)
    {
        await ExecuteAsync(transaction, cancel, """
            INSERT INTO sales.sale
                (branch_id, id, request_id, actor_subject, customer_id, cash_amount, cash_movement_id, day_id, occurred_at, is_exchange, payment_request)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::text)
            """, branchId, saleId, requestId, subject, OptionalId(customerId), cashAmount,
            OptionalId(cashAmount > 0 ? saleId : null), day.Id, now, exchange, new NpgsqlParameter { NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Text, Value = (object?)paymentRequest ?? DBNull.Value });
        foreach (var match in matches)
        {
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO sales.sale_line (branch_id, sale_id, piece_id, product_name, amount) VALUES ($1, $2, $3, $4, $5)
                """, branchId, saleId, match.PieceId, match.ProductName, match.SalePrice);
            await using var reserve = Command(transaction, """
                UPDATE inventory.piece SET active_sale_id = $3
                WHERE branch_id = $1 AND id = $2 AND active_sale_id IS NULL AND NOT supplier_returned
                    AND COALESCE(to_jsonb(piece)->>'custody', 'stock') = 'stock' RETURNING id
                """, branchId, match.PieceId, saleId);
            if (await reserve.ExecuteScalarAsync(cancel) is not long)
            {
                return false;
            }
            await AppendStockAsync(transaction, branchId, match.PieceId, saleId, subject, "sold", now, cancel);
        }
        return true;
    }

    internal static Task<bool> StageRefundAsync(NpgsqlTransaction transaction, long branchId, string subject, RefundInput input,
        CancellationToken cancel) =>
        StageRefundAsync(transaction, branchId, subject, input.Id, input.SaleId, [input.PieceId], input.DayId,
            input.CashAmount, input.OccurredAt, cancel);

    private static async Task<bool> StageRefundAsync(NpgsqlTransaction transaction, long branchId, string subject,
        Guid id, Guid saleId, IEnumerable<long> pieces, Guid dayId, decimal cashAmount, DateTimeOffset now, CancellationToken cancel, Guid? cardId = null)
    {
        await ExecuteAsync(transaction, cancel, """
            INSERT INTO sales.refund
                (branch_id, id, sale_id, actor_subject, cash_amount, cash_movement_id, day_id, occurred_at, card_movement_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            """, branchId, id, saleId, subject, cashAmount,
            OptionalId(cashAmount > 0 ? id : null), dayId, now, OptionalId(cardId));

        foreach (var piece in pieces)
        {
            await using var restore = Command(transaction, """
                UPDATE inventory.piece SET active_sale_id = NULL
                WHERE branch_id = $1 AND id = $2 AND active_sale_id = $3 RETURNING id
                """, branchId, piece, saleId);
            if (await restore.ExecuteScalarAsync(cancel) is not long)
            {
                return false;
            }
            await AppendStockAsync(transaction, branchId, piece, saleId, subject, "returned", now, cancel);
        }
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
                   d.business_date, s.occurred_at, s.customer_id, s.cash_amount, s.is_exchange, s.payment_request
            FROM sales.sale s
            JOIN sales.sale_line l ON (l.branch_id, l.sale_id) = (s.branch_id, s.id)
            JOIN inventory.piece p ON (p.branch_id, p.id) = (l.branch_id, l.piece_id)
            JOIN cash.register_day d ON (d.branch_id, d.id) = (s.branch_id, s.day_id)
            WHERE s.branch_id = $1 AND {key} = $2
            ORDER BY p.barcode COLLATE "C"
            """, branchId, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        if (!await reader.ReadAsync(cancel))
        {
            return null;
        }

        var saleId = reader.GetGuid(0);
        var actor = reader.GetString(1);
        var dayId = reader.GetGuid(6);
        var businessDate = reader.GetFieldValue<DateOnly>(7);
        var occurredAt = reader.GetFieldValue<DateTimeOffset>(8);
        Guid? customerId = reader.IsDBNull(9) ? null : reader.GetGuid(9);
        var cashAmount = reader.GetDecimal(10);
        var exchange = reader.GetBoolean(11);
        var paymentRequest = reader.IsDBNull(12) ? null : reader.GetString(12);
        var lines = new List<SaleLine>();
        do
        {
            var price = reader.GetDecimal(5);
            lines.Add(new(reader.GetInt64(2), price, new(reader.GetString(3), reader.GetString(4), CashAmounts.Format(price))));
        }
        while (await reader.ReadAsync(cancel));

        await reader.DisposeAsync();
        var payments = paymentRequest is null ? null :
            await PaymentStore.ReadSalePaymentsAsync(transaction, branchId, saleId, cancel);
        var total = lines.Sum(line => line.Amount);
        var first = lines[0].Receipt;
        return new(new(saleId, first.Barcode, first.ProductName, CashAmounts.Format(total), dayId, businessDate,
            occurredAt, customerId, CashAmounts.Format(cashAmount), lines.Select(line => line.Receipt).ToList(), payments),
            lines, actor, total, cashAmount, exchange, paymentRequest);
    }

    private sealed record SaleLine(long PieceId, decimal Amount, SaleLineReceipt Receipt);
    private sealed record RefundRow(RefundReceipt Receipt, string Actor);
    private sealed record SaleRow(SaleReceipt Receipt, List<SaleLine> Lines, string Actor, decimal Amount, decimal CashAmount, bool IsExchange, string? PaymentRequest);
}

internal sealed record SalePermissions(bool CanSell, bool CanReturn);
internal sealed record SaleInput(Guid RequestId, string Barcode, decimal ExpectedAmount, Guid? CustomerId, decimal CashAmount);
internal sealed record BasketInput(Guid RequestId, IReadOnlyDictionary<string, decimal> Lines, Guid? CustomerId, decimal CashAmount,
    SalePaymentInput? Payments = null);
internal sealed record SaleLineReceipt(string Barcode, string ProductName, string Amount);
internal sealed record SaleReceipt(Guid Id, string Barcode, string ProductName, string Amount, Guid CashDayId,
    DateOnly BusinessDate, DateTimeOffset OccurredAt, Guid? CustomerId, string CashAmount, List<SaleLineReceipt> Lines,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] List<PaymentLine>? Payments = null);
internal sealed record RefundInput(Guid Id, Guid SaleId, long PieceId, Guid DayId, decimal CashAmount, DateTimeOffset OccurredAt);
internal sealed record RefundReceipt(Guid Id, Guid SaleId, string Amount, Guid CashDayId, DateOnly BusinessDate, DateTimeOffset OccurredAt,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? CardMovementId = null);
internal sealed record SaleDetails(SaleReceipt Sale, RefundReceipt? Refund,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] SaleBalance? Balance);
internal sealed record SaleBalance(string Due, string RefundableCash);
internal sealed record SaleResult<T>(string Status, T? Value = default) where T : class;
