using System.Data;
using System.Globalization;
using Bilsoft.Kuyumculuk.Api.Pricing;
using Bilsoft.Kuyumculuk.Api.Accounts;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Bilsoft.Kuyumculuk.Api.Sales;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Gold;

internal sealed class GoldStore(NpgsqlDataSource dataSource, CashStore cash, CashClock clock, PostgresPriceStore prices)
{
    private async Task<decimal?> PurchasePriceAsync(NpgsqlTransaction transaction, long branchId, CancellationToken cancel)
    {
        if (transaction.IsolationLevel == IsolationLevel.ReadCommitted)
        {
            await ExecuteAsync(transaction, cancel, "SELECT pg_advisory_xact_lock_shared($1)", branchId);
        }
        var market = await prices.ReadMarketAsync(transaction, branchId, cancel);
        var buy = market.Prices.Single(row => row.Symbol == MarketPrices.Gold && row.Direction == MarketPrices.Buy);
        return buy.Status == "FRESH" &&
            decimal.TryParse(buy.Amount, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var amount) &&
            MarketPrices.ValidAmount(amount) ? amount : null;
    }

    internal const string LotExits = """
        SELECT COALESCE(sum(m.fine_grams), 0) AS amount FROM gold.movement m
        WHERE (m.branch_id, m.receipt_id) = (r.branch_id, r.id) AND m.kind <> 'received'
        """;
    private const string ReadLots = $"""
        SELECT r.id, r.customer_id, p.name, r.physical_grams, r.metal_grams, r.fineness, r.fine_grams,
               r.price_per_fine_gram, r.agreed_amount, r.settlement, r.cash_delta, r.occurred_at, r.actor_subject,
               i.barcode, l.product_name, l.amount, l.piece_id, i.active_sale_id, e.kind, r.fine_grams - spent.amount, EXISTS (SELECT FROM gold.movement c WHERE (c.branch_id, c.receipt_id) = (r.branch_id, r.id) AND c.kind = 'conversion_out')
        FROM gold.receipt r
        JOIN accounts.party p ON (p.branch_id, p.id) = (r.branch_id, r.customer_id)
        LEFT JOIN sales.sale_line l ON (l.branch_id, l.sale_id) = (r.branch_id, r.sale_id)
        LEFT JOIN inventory.piece i ON (i.branch_id, i.id) = (l.branch_id, l.piece_id)
        LEFT JOIN gold.movement e ON (e.branch_id, e.receipt_id) = (r.branch_id, r.id) AND e.kind IN ('withdrawn', 'reversed')
        CROSS JOIN LATERAL ({LotExits}) spent
        """;
    private const string ReadMovements = """
        SELECT id, receipt_id, kind, fine_grams, reason, cash_delta, due_reversed, occurred_at, request_id, actor_subject
        FROM gold.movement
        """;

    public Task<GoldResult<GoldSnapshot>> ListAsync(string subject, long branchId, CancellationToken cancel) =>
        InBranchAsync<GoldSnapshot>(subject, branchId, null, write: false, async (transaction, permissions) =>
        {
            var lots = new List<GoldLot>();
            await using (var command = Command(transaction, $"{ReadLots} WHERE r.branch_id = $1 ORDER BY r.occurred_at DESC, r.id", branchId))
            await using (var reader = await command.ExecuteReaderAsync(cancel))
            {
                while (await reader.ReadAsync(cancel))
                {
                    var row = ReadLot(reader);
                    lots.Add(new(row.Receipt, row.Exit ?? (row.Remaining > 0 ? "available" : reader.GetBoolean(20) ? "conversion_out" : "settled"),
                        GoldWeighing.Fine(row.Remaining)));
                }
            }

            var movements = new List<GoldMovement>();
            decimal balance = 0;
            await using (var command = Command(transaction, $"{ReadMovements} WHERE branch_id = $1 ORDER BY occurred_at DESC, id", branchId))
            await using (var reader = await command.ExecuteReaderAsync(cancel))
            {
                while (await reader.ReadAsync(cancel))
                {
                    var quantity = reader.GetDecimal(3);
                    balance += reader.GetString(2) == "received" ? quantity : -quantity;
                    movements.Add(ReadMovement(reader));
                }
            }

            return new("found", new(permissions, await PurchasePriceAsync(transaction, branchId, cancel) is { } price ? CashAmounts.Format(price) : null,
                GoldWeighing.Fine(balance), lots, movements));
        }, cancel);

    public Task<GoldResult<GoldQuote>> QuoteAsync(string subject, long branchId, GoldWeighing weight, string? barcode, CancellationToken cancel) =>
        InBranchAsync<GoldQuote>(subject, branchId, p => barcode is null ? p.CanBuy : p.CanExchange, write: false, async (transaction, _) =>
        {
            if (await PurchasePriceAsync(transaction, branchId, cancel) is not { } unitPrice)
            {
                return new("purchase_price_unavailable");
            }

            if (await FindCustomerAsync(transaction, branchId, weight.CustomerId, cancel) is null)
            {
                return new("not_found");
            }

            InventoryMatch? match = null;
            if (barcode is not null)
            {
                match = await InventoryStore.FindByBarcodeAsync(transaction, branchId, barcode, cancel);
                if (match is null || !match.Piece.Available)
                {
                    return new(match is null ? "not_found" : "piece_unavailable");
                }
            }

            var referenceValue = decimal.Round(weight.FineGrams * unitPrice, 2, MidpointRounding.AwayFromZero);
            return new("found", new(GoldWeighing.Fine(weight.FineGrams), CashAmounts.Format(unitPrice),
                CashAmounts.Format(referenceValue), CashAmounts.Format(weight.AgreedAmount), barcode, match?.ProductName,
                match is null ? null : CashAmounts.Format(match.SalePrice),
                match is null ? null : CashAmounts.Format(match.SalePrice - weight.AgreedAmount)));
        }, cancel);

    public Task<GoldResult<GoldReceipt>> RecordAsync(string subject, long branchId, GoldInput input, CancellationToken cancel) =>
        InBranchAsync<GoldReceipt>(subject, branchId, p => input.Barcode is null ? p.CanBuy : p.CanExchange, write: true, async (transaction, _) =>
        {
            var weight = input.Weight;
            var existing = await FindLotAsync(transaction, branchId, input.RequestId, byRequest: true, cancel);
            if (existing is not null)
            {
                return existing.Actor == subject && existing.Weight == weight && existing.UnitPrice == input.ExpectedUnitPrice &&
                    existing.Receipt.Barcode == input.Barcode && existing.SaleAmount == input.ExpectedSaleAmount &&
                    existing.Receipt.Settlement == input.Settlement
                    ? new("replayed", existing.Receipt) : new("receipt_conflict");
            }

            if (await PurchasePriceAsync(transaction, branchId, cancel) is not { } unitPrice)
            {
                return new("purchase_price_unavailable");
            }
            if (unitPrice != input.ExpectedUnitPrice)
            {
                return new("purchase_price_changed");
            }

            var customer = await FindCustomerAsync(transaction, branchId, weight.CustomerId, cancel);
            if (customer is null)
            {
                return new("not_found");
            }

            var id = Guid.NewGuid();
            var now = clock.UtcNow();
            var cashDay = await CashStore.RequireOpenDayAsync(transaction, branchId, now, cancel);
            if (cashDay.Value is not { } day)
            {
                return new(cashDay.Status);
            }

            InventoryMatch? match = null;
            var difference = -weight.AgreedAmount;
            if (input.Barcode is { } barcode)
            {
                match = await InventoryStore.FindByBarcodeAsync(transaction, branchId, barcode, cancel);
                if (match is null || !match.Piece.Available)
                {
                    return new(match is null ? "not_found" : "piece_unavailable");
                }
                if (match.SalePrice != input.ExpectedSaleAmount)
                {
                    return new("price_changed");
                }

                difference = match.SalePrice - weight.AgreedAmount;
                if ((input.Settlement == "none" && difference != 0) || (input.Settlement == "cash" && difference == 0) ||
                    (input.Settlement == "account" && difference <= 0))
                {
                    return new("invalid_settlement");
                }

                await using var usedKey = Command(transaction,
                    "SELECT EXISTS (SELECT FROM sales.sale WHERE branch_id = $1 AND request_id = $2)", branchId, input.RequestId);
                if (await usedKey.ExecuteScalarAsync(cancel) is true)
                {
                    return new("receipt_conflict");
                }

                var saleCash = input.Settlement == "cash" && difference > 0 ? difference : 0;
                var sale = new SaleInput(input.RequestId, barcode, match.SalePrice, customer.Id, saleCash);
                if (!await SaleStore.StageSaleAsync(transaction, branchId, subject, id, sale, match, day, now, exchange: true, cancel))
                {
                    return new("piece_unavailable");
                }
            }

            var cashDelta = input.Settlement == "cash" ? difference : 0;
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO gold.receipt (branch_id, id, request_id, customer_id, sale_id, physical_grams, metal_grams,
                    fineness, price_per_fine_gram, agreed_amount, settlement, cash_delta, cash_movement_id, actor_subject, occurred_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
                """, branchId, id, input.RequestId, customer.Id, OptionalId(match is null ? null : id), weight.PhysicalGrams,
                weight.MetalGrams, weight.Fineness, unitPrice, weight.AgreedAmount, input.Settlement, cashDelta,
                OptionalId(cashDelta == 0 ? null : id), subject, now);

            await ExecuteAsync(transaction, cancel, """
                INSERT INTO gold.movement (branch_id, id, receipt_id, kind, fine_grams, reason, actor_subject, occurred_at)
                VALUES ($1, $2, $2, 'received', $3, $4, $5, $6)
                """, branchId, id, weight.FineGrams, match is null ? "Hurda altın alımı" : "Takas hurda girişi", subject, now);

            if (cashDelta != 0)
            {
                var kind = match is null ? CommerceCashKind.GoldPurchase :
                    cashDelta > 0 ? CommerceCashKind.ExchangeIn : CommerceCashKind.ExchangeOut;
                var payment = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                    new(id, kind, decimal.Abs(cashDelta), id.ToString()), cancel, now);
                if (payment.Status != "created")
                {
                    return new(payment.Status);
                }
            }

            if (input.Settlement == "account")
            {
                await AccountStore.AppendAsync(transaction, branchId, subject, now,
                    new(id, customer.Id, "sale", "TRY", difference, true, SaleId: id), cancel);
            }

            return new("created", MakeReceipt(id, weight, customer.Name, unitPrice, input.Settlement, cashDelta, now,
                match?.Piece.Barcode, match?.ProductName, match?.SalePrice));
        }, cancel);

    public Task<GoldResult<TradeDetails>> TradeAsync(string subject, long branchId, Guid id, CancellationToken cancel) =>
        InBranchAsync<TradeDetails>(subject, branchId, p => p.CanReverse, write: false, async (transaction, _) =>
        {
            var lot = await FindLotAsync(transaction, branchId, id, byRequest: false, cancel);
            if (lot?.SaleAmount is null)
            {
                return new("not_found");
            }

            if (lot.Exit is not null)
            {
                var exit = await FindExitAsync(transaction, branchId, id, byRequest: false, cancel);
                return new("found", new(lot.Receipt, exit?.Movement, null, lot.ProductReturnable));
            }

            var reversal = await ReversalAmountsAsync(transaction, branchId, lot, cancel);
            return new("found", new(lot.Receipt, null,
                new(CashAmounts.Format(reversal.CashDelta), CashAmounts.Format(reversal.Due)),
                lot.ProductReturnable && lot.Remaining == lot.Weight.FineGrams));
        }, cancel);

    public Task<GoldResult<GoldMovement>> ReverseAsync(string subject, long branchId, Guid id, TradeReverseInput input, CancellationToken cancel) =>
        InBranchAsync<GoldMovement>(subject, branchId, p => p.CanReverse, write: true, async (transaction, _) =>
        {
            var prior = await FindExitAsync(transaction, branchId, input.RequestId, byRequest: true, cancel);
            if (prior is not null)
            {
                return prior.Actor == subject && prior.Movement.ReceiptId == id && prior.Movement.Kind == "reversed" &&
                    prior.Movement.CashDelta == CashAmounts.Format(input.ExpectedCashDelta) &&
                    prior.Movement.DueReversed == CashAmounts.Format(input.ExpectedDue)
                    ? new("replayed", prior.Movement) : new("movement_conflict");
            }

            var lot = await FindLotAsync(transaction, branchId, id, byRequest: false, cancel);
            if (lot?.PieceId is not { } piece)
            {
                return new("not_found");
            }
            if (lot.Exit is not null)
            {
                return new(lot.Exit == "reversed" ? "already_reversed" : "scrap_unavailable");
            }
            if (lot.Remaining != lot.Weight.FineGrams)
            {
                return new("scrap_unavailable");
            }
            if (!lot.ProductReturnable)
            {
                return new("piece_unavailable");
            }

            var amounts = await ReversalAmountsAsync(transaction, branchId, lot, cancel);
            if (amounts.CashDelta != input.ExpectedCashDelta || amounts.Due != input.ExpectedDue)
            {
                return new("reversal_changed");
            }

            var now = clock.UtcNow();
            var cashDay = await CashStore.RequireOpenDayAsync(transaction, branchId, now, cancel);
            if (cashDay.Value is not { } day)
            {
                return new(cashDay.Status);
            }

            var refundId = Guid.NewGuid();
            if (!await SaleStore.StageRefundAsync(transaction, branchId, subject,
                new(refundId, id, piece, day.Id, decimal.Max(0, -amounts.CashDelta), now), cancel))
            {
                return new("piece_unavailable");
            }

            if (amounts.CashDelta != 0)
            {
                var kind = amounts.CashDelta > 0 ? CommerceCashKind.ExchangeReverseIn : CommerceCashKind.ExchangeReverseOut;
                var payment = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                    new(refundId, kind, decimal.Abs(amounts.CashDelta), id.ToString()), cancel, now);
                if (payment.Status != "created")
                {
                    return new(payment.Status);
                }
            }

            if (amounts.Due > 0)
            {
                await AccountStore.AppendAsync(transaction, branchId, subject, now,
                    new(refundId, lot.Weight.CustomerId, "refund", "TRY", amounts.Due, false, SaleId: id, RefundId: refundId), cancel);
            }

            const string reason = "Takas iadesinde müşteriye hurda teslimi";
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO gold.movement (branch_id, id, receipt_id, request_id, kind, fine_grams, reason, refund_id,
                    cash_delta, due_reversed, cash_movement_id, actor_subject, occurred_at)
                VALUES ($1, $2, $3, $4, 'reversed', $5, $6, $2, $7, $8, $9, $10, $11)
                """, branchId, refundId, id, input.RequestId, lot.Weight.FineGrams, reason, amounts.CashDelta, amounts.Due,
                OptionalId(amounts.CashDelta == 0 ? null : refundId), subject, now);
            return new("created", new(refundId, id, "reversed", GoldWeighing.Fine(lot.Weight.FineGrams), reason,
                CashAmounts.Format(amounts.CashDelta), CashAmounts.Format(amounts.Due), now));
        }, cancel);

    public Task<GoldResult<GoldMovement>> WithdrawAsync(string subject, long branchId, Guid id, Guid requestId, string reason,
        CancellationToken cancel) =>
        InBranchAsync<GoldMovement>(subject, branchId, p => p.CanWithdraw, write: true, async (transaction, _) =>
        {
            var existing = await FindExitAsync(transaction, branchId, requestId, byRequest: true, cancel);
            if (existing is not null)
            {
                return existing.Actor == subject && existing.Movement.ReceiptId == id && existing.Movement.Kind == "withdrawn" &&
                    existing.Movement.Reason == reason ? new("replayed", existing.Movement) : new("movement_conflict");
            }

            var lot = await FindLotAsync(transaction, branchId, id, byRequest: false, cancel);
            if (lot is null)
            {
                return new("not_found");
            }
            if (lot.Remaining <= 0)
            {
                return new("scrap_unavailable");
            }

            var movementId = Guid.NewGuid();
            var now = clock.UtcNow();
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO gold.movement (branch_id, id, receipt_id, request_id, kind, fine_grams, reason, actor_subject, occurred_at)
                VALUES ($1, $2, $3, $4, 'withdrawn', $5, $6, $7, $8)
                """, branchId, movementId, id, requestId, lot.Remaining, reason, subject, now);
            return new("created", new(movementId, id, "withdrawn", GoldWeighing.Fine(lot.Remaining), reason, null, null, now));
        }, cancel);

    internal static async Task<(short Fineness, decimal Remaining)?> FindWorkshopLotAsync(NpgsqlTransaction transaction,
        long branch, Guid id, CancellationToken cancel)
    {
        var lot = await FindLotAsync(transaction, branch, id, byRequest: false, cancel);
        return lot is null ? null : (lot.Weight.Fineness, lot.Remaining);
    }

    internal static async Task<string> PaySupplierInTransactionAsync(NpgsqlTransaction transaction, long branchId,
        string subject, Guid id, Guid lotId, decimal grams, DateTimeOffset now, CancellationToken cancel)
    {
        var lot = await FindLotAsync(transaction, branchId, lotId, byRequest: false, cancel);
        if (lot is null || lot.Remaining < grams)
        {
            return lot is null ? "not_found" : "insufficient_gold";
        }
        await ExecuteAsync(transaction, cancel, """
            INSERT INTO gold.movement (branch_id, id, receipt_id, kind, fine_grams, reason, actor_subject, occurred_at)
            VALUES ($1, $2, $3, 'supplier_payment', $4, 'Has gram borcu fiziksel altın ödemesi', $5, $6)
            """, branchId, id, lotId, grams, subject, now);
        return "created";
    }

    private async Task<GoldResult<T>> InBranchAsync<T>(string subject, long branchId, Func<GoldPermissions, bool>? permit, bool write,
        Func<NpgsqlTransaction, GoldPermissions, Task<GoldResult<T>>> action, CancellationToken cancel) where T : class
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(
            write ? IsolationLevel.ReadCommitted : IsolationLevel.RepeatableRead, cancel);
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, branchId, cancel);
        GoldPermissions permissions;
        await using (var command = Command(transaction, """
            SELECT can_buy_gold, can_exchange_gold AND can_create_sale, can_manage_gold, can_manage_gold AND can_return_sale
            FROM pricing.branch_membership WHERE subject = $1 AND branch_id = $2
            """, subject, branchId))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            if (!await reader.ReadAsync(cancel))
            {
                return new("not_found");
            }
            permissions = new(reader.GetBoolean(0), reader.GetBoolean(1), reader.GetBoolean(2), reader.GetBoolean(3));
        }

        if (permit is not null && !permit(permissions))
        {
            return new("forbidden");
        }

        // Sales, collection, cash close and gold exits use the same branch lock.
        if (write)
        {
            await CashStore.LockBranchAsync(transaction, branchId, cancel);
        }
        var result = await action(transaction, permissions);
        if (result.Status == "created")
        {
            await transaction.CommitAsync(cancel);
        }
        return result;
    }

    private static async Task<AccountParty?> FindCustomerAsync(NpgsqlTransaction transaction, long branchId, Guid id, CancellationToken cancel)
    {
        var party = await AccountStore.FindPartyAsync(transaction, branchId, id, cancel);
        return party?.Kind == "customer" ? party : null;
    }

    private static async Task<LotRow?> FindLotAsync(NpgsqlTransaction transaction, long branchId, Guid id, bool byRequest, CancellationToken cancel)
    {
        var key = byRequest ? "request_id" : "id";
        await using var command = Command(transaction, $"{ReadLots} WHERE r.branch_id = $1 AND r.{key} = $2", branchId, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? ReadLot(reader) : null;
    }

    private static LotRow ReadLot(NpgsqlDataReader reader)
    {
        var id = reader.GetGuid(0);
        var weight = new GoldWeighing(reader.GetGuid(1), reader.GetDecimal(3), reader.GetDecimal(4), reader.GetInt16(5), reader.GetDecimal(8));
        var price = reader.GetDecimal(7);
        var cashDelta = reader.GetDecimal(10);
        decimal? saleAmount = reader.IsDBNull(15) ? null : reader.GetDecimal(15);
        var receipt = MakeReceipt(id, weight, reader.GetString(2), price, reader.GetString(9), cashDelta,
            reader.GetFieldValue<DateTimeOffset>(11), reader.IsDBNull(13) ? null : reader.GetString(13),
            reader.IsDBNull(14) ? null : reader.GetString(14), saleAmount);
        return new(receipt, reader.GetString(12), weight, price, cashDelta, saleAmount, reader.IsDBNull(16) ? null : reader.GetInt64(16),
            !reader.IsDBNull(17) && reader.GetGuid(17) == id, reader.IsDBNull(18) ? null : reader.GetString(18), reader.GetDecimal(19));
    }

    private static GoldReceipt MakeReceipt(Guid id, GoldWeighing weight, string customerName, decimal price, string settlement,
        decimal cashDelta, DateTimeOffset now, string? barcode, string? productName, decimal? saleAmount) =>
        new(id, weight.CustomerId, customerName, GoldWeighing.Weight(weight.PhysicalGrams), GoldWeighing.Weight(weight.MetalGrams),
            weight.Fineness, GoldWeighing.Fine(weight.FineGrams), CashAmounts.Format(price), CashAmounts.Format(weight.AgreedAmount),
            settlement, CashAmounts.Format(cashDelta), barcode, productName, saleAmount is { } amount ? CashAmounts.Format(amount) : null,
            saleAmount is { } total ? CashAmounts.Format(total - weight.AgreedAmount) : null, now);

    private static async Task<ExitRow?> FindExitAsync(NpgsqlTransaction transaction, long branchId, Guid id, bool byRequest, CancellationToken cancel)
    {
        var key = byRequest ? "request_id" : "receipt_id";
        await using var command = Command(transaction, $"{ReadMovements} WHERE branch_id = $1 AND kind IN ('withdrawn', 'reversed') AND {key} = $2",
            branchId, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? new(ReadMovement(reader), reader.GetString(9)) : null;
    }

    private static GoldMovement ReadMovement(NpgsqlDataReader reader) =>
        new(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), GoldWeighing.Fine(reader.GetDecimal(3)), reader.GetString(4),
            reader.IsDBNull(5) ? null : CashAmounts.Format(reader.GetDecimal(5)),
            reader.IsDBNull(6) ? null : CashAmounts.Format(reader.GetDecimal(6)), reader.GetFieldValue<DateTimeOffset>(7));

    private static async Task<(decimal CashDelta, decimal Due)> ReversalAmountsAsync(NpgsqlTransaction transaction, long branchId,
        LotRow lot, CancellationToken cancel)
    {
        if (lot.Receipt.Settlement != "account")
        {
            return (-lot.CashDelta, 0);
        }

        var due = await AccountStore.ReadDueAsync(transaction, branchId, lot.Receipt.Id, sale: true, cancel);
        var collected = lot.SaleAmount!.Value - lot.Weight.AgreedAmount - due;
        return (-collected, due);
    }

    private sealed record LotRow(GoldReceipt Receipt, string Actor, GoldWeighing Weight, decimal UnitPrice, decimal CashDelta,
        decimal? SaleAmount, long? PieceId, bool ProductReturnable, string? Exit, decimal Remaining);
    private sealed record ExitRow(GoldMovement Movement, string Actor);
}
