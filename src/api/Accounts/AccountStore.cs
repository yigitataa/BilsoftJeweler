using System.Data;
using System.Globalization;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Accounts;

internal sealed class AccountStore(NpgsqlDataSource dataSource, CashStore cash, CashClock clock)
{
    public Task<AccountResult<AccountSnapshot>> ListAsync(string subject, long branchId, CancellationToken cancel) =>
        InBranchAsync<AccountSnapshot>(subject, branchId, null, async (transaction, permissions) =>
        {
            await using var command = Command(transaction, """
                SELECT id, kind, name FROM accounts.party WHERE branch_id = $1 ORDER BY name, id
                """, branchId);
            await using var reader = await command.ExecuteReaderAsync(cancel);
            var parties = new List<AccountParty>();
            while (await reader.ReadAsync(cancel))
            {
                parties.Add(ReadParty(reader));
            }
            return new("found", new(permissions, parties));
        }, cancel);

    public Task<AccountResult<AccountStatement>> StatementAsync(string subject, long branchId, Guid partyId, CancellationToken cancel) =>
        InBranchAsync<AccountStatement>(subject, branchId, null, async (transaction, _) =>
        {
            var party = await FindPartyAsync(transaction, branchId, partyId, cancel);
            if (party is null)
            {
                return new("not_found");
            }

            var entries = new List<StatementEntry>();
            var sources = new Dictionary<Guid, decimal>();
            var fineSources = new Dictionary<Guid, decimal>();
            decimal lira = 0, fineGrams = 0;
            await using (var command = Command(transaction, """
                SELECT e.id, e.kind, e.unit, e.amount, e.is_debit, COALESCE(e.purchase_id, e.sale_id, f.source_id, e.id),
                       e.occurred_at, f.lot_id, f.cash_movement_id, f.gold_movement_id, f.day_id, f.rate, f.amount_try,
                       (SELECT r.id FROM gold.receipt r WHERE r.branch_id = e.branch_id AND r.id = e.sale_id AND r.sale_id IS NOT NULL)
                FROM accounts.entry e LEFT JOIN accounts.fine_settlement f ON (f.branch_id, f.id) = (e.branch_id, e.fine_settlement_id)
                WHERE e.branch_id = $1 AND e.party_id = $2 ORDER BY e.sequence
                """, branchId, partyId))
            await using (var reader = await command.ExecuteReaderAsync(cancel))
            {
                while (await reader.ReadAsync(cancel))
                {
                    var kind = reader.GetString(1);
                    var unit = reader.GetString(2);
                    var amount = reader.GetDecimal(3);
                    var debit = reader.GetBoolean(4);
                    var source = reader.GetGuid(5);
                    var change = debit ? amount : -amount;
                    var balance = unit == "TRY" ? lira += change : fineGrams += change;
                    if (unit == "TRY" && kind != "opening")
                    {
                        sources[source] = sources.GetValueOrDefault(source) + change;
                    }
                    if (unit == "FINE_GRAM" && party.Kind == "supplier")
                    {
                        fineSources[source] = fineSources.GetValueOrDefault(source) + change;
                    }

                    FinePaymentLink? payment = kind == "fine_settlement"
                        ? new(reader.IsDBNull(7) ? "TRY" : "FINE_GRAM", ReadId(reader, 7),
                            reader.IsDBNull(8) ? reader.GetGuid(9) : reader.GetGuid(8), ReadId(reader, 10),
                            reader.IsDBNull(11) ? null : CashAmounts.Format(reader.GetDecimal(11)),
                            reader.IsDBNull(12) ? null : CashAmounts.Format(reader.GetDecimal(12)))
                        : null;
                    entries.Add(new(reader.GetGuid(0), kind, unit, Format(unit, debit ? amount : 0),
                        Format(unit, debit ? 0 : amount), Format(unit, balance), source, reader.GetFieldValue<DateTimeOffset>(6), payment, ReadId(reader, 13)));
                }
            }

            var purchases = new List<PurchaseReceipt>();
            if (party.Kind == "supplier")
            {
                await using var command = Command(transaction, """
                    SELECT p.id, p.supplier_id, i.product_id, i.barcode, p.cost, p.cash_amount, p.occurred_at
                    FROM accounts.purchase p JOIN inventory.piece i ON (i.branch_id, i.id) = (p.branch_id, p.piece_id)
                    WHERE p.branch_id = $1 AND p.supplier_id = $2 ORDER BY p.occurred_at, p.id
                    """, branchId, partyId);
                await using var reader = await command.ExecuteReaderAsync(cancel);
                while (await reader.ReadAsync(cancel))
                {
                    purchases.Add(ReadPurchase(reader));
                }
            }

            var openSources = sources.Where(source => source.Value > 0)
                .Select(source => new AccountDue(source.Key, CashAmounts.Format(source.Value))).ToList();
            var openFineSources = fineSources.Where(source => source.Value > 0)
                .Select(source => new AccountDue(source.Key, Format("FINE_GRAM", source.Value))).ToList();
            return new("found", new(party, CashAmounts.Format(lira), Format("FINE_GRAM", fineGrams), entries, openSources,
                purchases, openFineSources));
        }, cancel);

    public Task<AccountResult<AccountParty>> CreatePartyAsync(string subject, long branchId, AccountParty party, CancellationToken cancel) =>
        InBranchAsync<AccountParty>(subject, branchId, p => p.CanManageAccounts, async (transaction, _) =>
        {
            if (await InsertPartyAsync(transaction, branchId, subject, party, cancel))
            {
                return new("created", party);
            }

            var saved = await FindPartyAsync(transaction, branchId, party.Id, cancel);
            await using var owner = Command(transaction, """
                SELECT actor_subject FROM accounts.party WHERE branch_id = $1 AND id = $2
                """, branchId, party.Id);
            return saved == party && (string?)await owner.ExecuteScalarAsync(cancel) == subject
                ? new("replayed", party) : new("account_conflict");
        }, cancel);

    public Task<AccountResult<OpeningReceipt>> OpenAsync(string subject, long branchId, Guid partyId, OpeningInput input,
        CancellationToken cancel) =>
        InBranchAsync<OpeningReceipt>(subject, branchId, p => p.CanManageAccounts, async (transaction, _) =>
        {
            if (await FindPartyAsync(transaction, branchId, partyId, cancel) is null)
            {
                return new("not_found");
            }

            await using var lookup = Command(transaction, """
                SELECT id, party_id, unit, amount, is_debit, actor_subject, kind
                FROM accounts.entry WHERE branch_id = $1
                    AND (id = $2 OR (kind = 'opening' AND party_id = $3 AND unit = $4))
                ORDER BY (id = $2) DESC LIMIT 1
                """, branchId, input.Id, partyId, input.Unit);
            var receipt = new OpeningReceipt(input.Id, partyId, input.Unit, Format(input.Unit, input.Amount), input.IsDebit);
            await using (var reader = await lookup.ExecuteReaderAsync(cancel))
            {
                if (await reader.ReadAsync(cancel))
                {
                    return reader.GetGuid(0) == input.Id && reader.GetGuid(1) == partyId && reader.GetString(2) == input.Unit &&
                        reader.GetDecimal(3) == input.Amount && reader.GetBoolean(4) == input.IsDebit && reader.GetString(5) == subject &&
                        reader.GetString(6) == "opening"
                        ? new("replayed", receipt) : new("opening_conflict");
                }
            }

            await AppendAsync(transaction, branchId, subject, clock.UtcNow(),
                new(input.Id, partyId, "opening", input.Unit, input.Amount, input.IsDebit), cancel);
            return new("created", receipt);
        }, cancel);

    public Task<AccountResult<PurchaseReceipt>> PurchaseAsync(string subject, long branchId, PurchaseInput input, CancellationToken cancel) =>
        InBranchAsync<PurchaseReceipt>(subject, branchId, p => p.CanPurchase, async (transaction, _) =>
        {
            await using var lookup = Command(transaction, """
                SELECT p.id, p.supplier_id, i.product_id, i.barcode, p.cost, p.cash_amount, p.occurred_at,
                       p.actor_subject, i.physical_grams, i.metal_grams
                FROM accounts.purchase p JOIN inventory.piece i ON (i.branch_id, i.id) = (p.branch_id, p.piece_id)
                WHERE p.branch_id = $1 AND p.request_id = $2
                """, branchId, input.RequestId);
            await using (var reader = await lookup.ExecuteReaderAsync(cancel))
            {
                if (await reader.ReadAsync(cancel))
                {
                    return reader.GetString(7) == subject && reader.GetGuid(1) == input.SupplierId &&
                        reader.GetGuid(2) == input.ProductId && reader.GetDecimal(4) == input.Cost &&
                        reader.GetDecimal(5) == input.CashAmount && reader.GetDecimal(8) == input.PhysicalGrams &&
                        reader.GetDecimal(9) == input.MetalGrams
                        ? new("replayed", ReadPurchase(reader)) : new("purchase_conflict");
                }
            }

            if ((await FindPartyAsync(transaction, branchId, input.SupplierId, cancel))?.Kind != "supplier")
            {
                return new("not_found");
            }

            var id = Guid.NewGuid();
            var now = clock.UtcNow();
            var stock = await InventoryStore.ReceiveInTransactionAsync(transaction, subject, branchId,
                new(input.ProductId, id, input.PhysicalGrams, input.MetalGrams), now, cancel);
            if (stock.Status != "created" || stock.Value is not { } received)
            {
                return new(stock.Status == "replayed" ? "purchase_conflict" : stock.Status);
            }

            var status = await RecordPurchaseAsync(transaction, subject, branchId, id, input.RequestId, input.SupplierId,
                received.Id, input.Cost, input.CashAmount, now, cancel);
            if (status != "created")
            {
                return new(status);
            }
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO accounts.purchase_document (branch_id, id, supplier_id, status, cash_amount, actor_subject, created_at, purchase_id)
                VALUES ($1, $2, $3, 'received', $4, $5, $6, $2)
                """, branchId, id, input.SupplierId, input.CashAmount, subject, now);
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO accounts.purchase_document_line
                    (branch_id, document_id, id, position, product_id, fineness, physical_grams, metal_grams, cost, piece_id)
                VALUES ($1, $2, $2, 1, $3, $4, $5, $6, $7, $8)
                """, branchId, id, input.ProductId,
                received.Piece.Fineness, input.PhysicalGrams, input.MetalGrams, input.Cost, received.Id);
            return new("created", new(id, input.SupplierId, input.ProductId, received.Piece.Barcode,
                CashAmounts.Format(input.Cost), CashAmounts.Format(input.CashAmount), now));
        }, cancel);

    internal async Task<string> RecordPurchaseAsync(NpgsqlTransaction transaction, string subject, long branchId,
        Guid id, Guid requestId, Guid supplierId, long firstPiece, decimal cost, decimal cashAmount, DateTimeOffset now,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
                INSERT INTO accounts.purchase
                    (branch_id, id, request_id, supplier_id, piece_id, cost, cash_amount, cash_movement_id, actor_subject, occurred_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT DO NOTHING
                """, branchId, id, requestId, supplierId, firstPiece, cost, cashAmount,
            OptionalId(cashAmount > 0 ? id : null), subject, now);
        if (await command.ExecuteNonQueryAsync(cancel) != 1)
        {
            return "purchase_conflict";
        }
        if (cashAmount > 0)
        {
            var payment = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                new(id, CommerceCashKind.PurchaseCash, cashAmount, id.ToString()), cancel, now);
            if (payment.Status != "created")
            {
                return payment.Status;
            }
        }
        var due = cost - cashAmount;
        if (due > 0)
        {
            await AppendAsync(transaction, branchId, subject, now,
                new(id, supplierId, "purchase", "TRY", due, true, PurchaseId: id), cancel);
        }
        return "created";
    }

    public Task<AccountResult<SettlementReceipt>> SettleAsync(string subject, long branchId, Guid sourceId, bool collection,
        Guid requestId, decimal amount, CancellationToken cancel) =>
        InBranchAsync<SettlementReceipt>(subject, branchId, p => collection ? p.CanCollect : p.CanPaySupplier, async (transaction, _) =>
        {
            var purchaseId = collection ? (Guid?)null : sourceId;
            var saleId = collection ? sourceId : (Guid?)null;
            await using var lookup = Command(transaction, """
                SELECT id, party_id, amount, occurred_at, actor_subject,
                       purchase_id IS NOT DISTINCT FROM $3 AND sale_id IS NOT DISTINCT FROM $4
                FROM accounts.settlement WHERE branch_id = $1 AND request_id = $2
                """, branchId, requestId, OptionalId(purchaseId), OptionalId(saleId));
            await using (var reader = await lookup.ExecuteReaderAsync(cancel))
            {
                if (await reader.ReadAsync(cancel))
                {
                    return reader.GetBoolean(5) && reader.GetString(4) == subject && reader.GetDecimal(2) == amount
                        ? new("replayed", new(reader.GetGuid(0), reader.GetGuid(1), sourceId, CashAmounts.Format(amount),
                            reader.GetFieldValue<DateTimeOffset>(3)))
                        : new("settlement_conflict");
                }
            }

            var sourceQuery = collection
                ? "SELECT customer_id FROM sales.sale WHERE branch_id = $1 AND id = $2 AND customer_id IS NOT NULL"
                : "SELECT supplier_id FROM accounts.purchase WHERE branch_id = $1 AND id = $2";
            await using var source = Command(transaction, sourceQuery, branchId, sourceId);
            if (await source.ExecuteScalarAsync(cancel) is not Guid partyId)
            {
                return new("not_found");
            }

            if (amount > await ReadDueAsync(transaction, branchId, sourceId, collection, cancel))
            {
                return new("amount_exceeds_due");
            }

            var id = Guid.NewGuid();
            var now = clock.UtcNow();
            var kind = collection ? CommerceCashKind.CustomerCollection : CommerceCashKind.SupplierPayment;
            var payment = await cash.AppendCommerceMovementAsync(transaction, subject, branchId,
                new(id, kind, amount, sourceId.ToString()), cancel, now);
            if (payment.Status != "created")
            {
                return new(payment.Status);
            }

            await ExecuteAsync(transaction, cancel, """
                INSERT INTO accounts.settlement
                    (branch_id, id, request_id, party_id, purchase_id, sale_id, amount, actor_subject, occurred_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                """, branchId, id, requestId, partyId, OptionalId(purchaseId), OptionalId(saleId), amount, subject, now);
            await AppendAsync(transaction, branchId, subject, now,
                new(id, partyId, "settlement", "TRY", amount, false, purchaseId, saleId, SettlementId: id), cancel);
            return new("created", new(id, partyId, sourceId, CashAmounts.Format(amount), now));
        }, cancel);

    internal static async Task<bool> InsertPartyAsync(NpgsqlTransaction transaction, long branchId, string subject,
        AccountParty party, CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            INSERT INTO accounts.party (branch_id, id, kind, name, actor_subject) VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (branch_id, id) DO NOTHING RETURNING id
            """, branchId, party.Id, party.Kind, party.Name, subject);
        return await command.ExecuteScalarAsync(cancel) is Guid;
    }

    internal static async Task<AccountParty?> FindPartyAsync(NpgsqlTransaction transaction, long branchId, Guid id, CancellationToken cancel)
    {
        await using var command = Command(transaction,
            "SELECT id, kind, name FROM accounts.party WHERE branch_id = $1 AND id = $2", branchId, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? ReadParty(reader) : null;
    }

    internal static Task AppendAsync(NpgsqlTransaction transaction, long branchId, string subject, DateTimeOffset now,
        AccountEntry entry, CancellationToken cancel) => ExecuteAsync(transaction, cancel, """
            INSERT INTO accounts.entry
                (branch_id, id, party_id, kind, unit, amount, is_debit, purchase_id, sale_id, settlement_id, refund_id, actor_subject, occurred_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            """, branchId, entry.Id, entry.PartyId, entry.Kind, entry.Unit, entry.Amount, entry.IsDebit, OptionalId(entry.PurchaseId),
            OptionalId(entry.SaleId), OptionalId(entry.SettlementId), OptionalId(entry.RefundId), subject, now);

    internal static async Task<decimal> ReadDueAsync(NpgsqlTransaction transaction, long branchId, Guid sourceId, bool sale,
        CancellationToken cancel)
    {
        var source = sale ? "sale_id" : "purchase_id";
        await using var command = Command(transaction, $"""
            SELECT COALESCE(sum(CASE WHEN is_debit THEN amount ELSE -amount END), 0)
            FROM accounts.entry WHERE branch_id = $1 AND {source} = $2
            """, branchId, sourceId);
        return (decimal)(await command.ExecuteScalarAsync(cancel))!;
    }

    internal async Task<AccountResult<T>> InBranchAsync<T>(string subject, long branchId, Func<AccountPermissions, bool>? write,
        Func<NpgsqlTransaction, AccountPermissions, Task<AccountResult<T>>> action, CancellationToken cancel) where T : class
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(
            write is null ? IsolationLevel.RepeatableRead : IsolationLevel.ReadCommitted, cancel);
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, branchId, cancel);
        await using var command = Command(transaction, """
            SELECT can_manage_accounts, can_manage_purchases AND can_receive_stock, can_manage_purchases, can_collect_receivables
            FROM pricing.branch_membership WHERE subject = $1 AND branch_id = $2
            """, subject, branchId);
        AccountPermissions permissions;
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            if (!await reader.ReadAsync(cancel))
            {
                return new("not_found");
            }
            permissions = new(reader.GetBoolean(0), reader.GetBoolean(1), reader.GetBoolean(2), reader.GetBoolean(3));
        }

        if (write is not null)
        {
            if (!write(permissions))
            {
                return new("forbidden");
            }

            // The same lock protects the source balance against another payment or refund.
            await CashStore.LockBranchAsync(transaction, branchId, cancel);
        }

        var result = await action(transaction, permissions);
        if (result.Status == "created")
        {
            await transaction.CommitAsync(cancel);
        }
        return result;
    }

    private static AccountParty ReadParty(NpgsqlDataReader reader) => new(reader.GetGuid(0), reader.GetString(1), reader.GetString(2));

    private static PurchaseReceipt ReadPurchase(NpgsqlDataReader reader) =>
        new(reader.GetGuid(0), reader.GetGuid(1), reader.GetGuid(2), reader.GetString(3), CashAmounts.Format(reader.GetDecimal(4)),
            CashAmounts.Format(reader.GetDecimal(5)), reader.GetFieldValue<DateTimeOffset>(6));

    private static Guid? ReadId(NpgsqlDataReader reader, int column) => reader.IsDBNull(column) ? null : reader.GetGuid(column);

    private static string Format(string unit, decimal amount) => unit == "TRY"
        ? CashAmounts.Format(amount) : amount.ToString("0.000000", CultureInfo.InvariantCulture);
}

internal sealed record AccountPermissions(bool CanManageAccounts, bool CanPurchase, bool CanPaySupplier, bool CanCollect);
internal sealed record AccountParty(Guid Id, string Kind, string Name);
internal sealed record AccountSnapshot(AccountPermissions Permissions, List<AccountParty> Parties);
internal sealed record AccountStatement(AccountParty Party, string BalanceTry, string BalanceFineGrams, List<StatementEntry> Entries,
    List<AccountDue> OpenSources, List<PurchaseReceipt> Purchases, List<AccountDue> OpenFineSources);
internal sealed record StatementEntry(Guid Id, string Kind, string Unit, string Debit, string Credit, string Balance, Guid SourceId,
    DateTimeOffset OccurredAt, FinePaymentLink? Payment, Guid? SourceGoldId);
internal sealed record FinePaymentLink(string Unit, Guid? LotId, Guid MovementId, Guid? CashDayId, string? Rate, string? AmountTry);
internal sealed record AccountDue(Guid SourceId, string Balance);
internal sealed record OpeningInput(Guid Id, string Unit, decimal Amount, bool IsDebit);
internal sealed record OpeningReceipt(Guid Id, Guid PartyId, string Unit, string Amount, bool IsDebit);
internal sealed record PurchaseInput(Guid RequestId, Guid SupplierId, Guid ProductId, decimal PhysicalGrams, decimal MetalGrams,
    decimal Cost, decimal CashAmount);
internal sealed record PurchaseReceipt(Guid Id, Guid SupplierId, Guid ProductId, string Barcode, string Cost, string CashAmount,
    DateTimeOffset OccurredAt);
internal sealed record SettlementReceipt(Guid Id, Guid PartyId, Guid SourceId, string Amount, DateTimeOffset OccurredAt);
internal sealed record AccountEntry(Guid Id, Guid PartyId, string Kind, string Unit, decimal Amount, bool IsDebit,
    Guid? PurchaseId = null, Guid? SaleId = null, Guid? SettlementId = null, Guid? RefundId = null);
internal sealed record AccountResult<T>(string Status, T? Value = null) where T : class;
