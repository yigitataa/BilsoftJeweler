using System.Globalization;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Accounts;

internal sealed class PurchaseDocumentStore(AccountStore accounts, CashClock clock)
{
    public Task<AccountResult<List<PurchaseDocumentSummary>>> ListAsync(string subject, long branchId, CancellationToken cancel) =>
        accounts.InBranchAsync<List<PurchaseDocumentSummary>>(subject, branchId, null, async (transaction, _) =>
        {
            await using var command = Command(transaction, """
                SELECT d.id, p.name, d.status, d.created_at
                FROM accounts.purchase_document d JOIN accounts.party p
                    ON (p.branch_id, p.id) = (d.branch_id, d.supplier_id)
                WHERE d.branch_id = $1 ORDER BY d.created_at DESC, d.id DESC
                """, branchId);
            await using var reader = await command.ExecuteReaderAsync(cancel);
            var documents = new List<PurchaseDocumentSummary>();
            while (await reader.ReadAsync(cancel))
            {
                documents.Add(new(reader.GetGuid(0), reader.GetString(1), reader.GetString(2),
                    reader.GetFieldValue<DateTimeOffset>(3)));
            }
            return new("found", documents);
        }, cancel);

    public Task<AccountResult<PurchaseDocument>> ReadAsync(string subject, long branchId, Guid id, CancellationToken cancel) =>
        accounts.InBranchAsync<PurchaseDocument>(subject, branchId, null, async (transaction, _) =>
            await ReadDocumentAsync(transaction, branchId, id, cancel) is { } document
                ? new("found", document) : new("not_found"), cancel);

    public Task<AccountResult<PurchaseDocument>> SaveAsync(string subject, long branchId, DocumentDraft input, CancellationToken cancel) =>
        accounts.InBranchAsync<PurchaseDocument>(subject, branchId, p => p.CanPurchase, async (transaction, _) =>
        {
            var saved = await ReadDocumentAsync(transaction, branchId, input.Id, cancel);
            if (saved is null ? input.Revision != 0 : saved.Revision != input.Revision || saved.Status != "draft")
            {
                return new("document_conflict");
            }
            if ((await AccountStore.FindPartyAsync(transaction, branchId, input.SupplierId, cancel))?.Kind != "supplier")
            {
                return new("not_found");
            }

            if (saved is null)
            {
                await ExecuteAsync(transaction, cancel, """
                    INSERT INTO accounts.purchase_document (branch_id, id, supplier_id, status, cash_amount, actor_subject, created_at)
                    VALUES ($1, $2, $3, 'draft', $4, $5, $6)
                    """, branchId, input.Id, input.SupplierId, input.CashAmount, subject, clock.UtcNow());
            }
            else
            {
                await ExecuteAsync(transaction, cancel, """
                    UPDATE accounts.purchase_document SET supplier_id = $3, cash_amount = $4, revision = revision + 1
                    WHERE branch_id = $1 AND id = $2
                    """, branchId, input.Id, input.SupplierId, input.CashAmount);
                await ExecuteAsync(transaction, cancel, """
                    DELETE FROM accounts.purchase_document_line WHERE branch_id = $1 AND document_id = $2
                    """, branchId, input.Id);
            }

            for (var index = 0; index < input.Lines.Count; index++)
            {
                var line = input.Lines[index];
                await using var command = Command(transaction, """
                    INSERT INTO accounts.purchase_document_line
                        (branch_id, document_id, id, position, product_id, fineness, physical_grams, metal_grams, cost)
                    SELECT branch_id, $2, $3, $4, id, fineness, $6, $7, $8
                    FROM inventory.product WHERE branch_id = $1 AND id = $5
                    """, branchId, input.Id, Guid.NewGuid(), index + 1, line.ProductId, line.PhysicalGrams, line.MetalGrams, line.Cost);
                if (await command.ExecuteNonQueryAsync(cancel) != 1)
                {
                    return new("not_found");
                }
            }
            return new("created", await ReadDocumentAsync(transaction, branchId, input.Id, cancel));
        }, cancel);

    public Task<AccountResult<PurchaseDocument>> TransitionAsync(string subject, long branchId, Guid id, int revision,
        string action, CancellationToken cancel) =>
        accounts.InBranchAsync<PurchaseDocument>(subject, branchId, p => p.CanPurchase, async (transaction, _) =>
        {
            var document = await ReadDocumentAsync(transaction, branchId, id, cancel);
            if (document is null)
            {
                return new("not_found");
            }
            if ((action == "receive" && document.Status == "received") ||
                (action == "cancel" && document.Status == "cancelled"))
            {
                return new("replayed", document);
            }
            if (document.Revision != revision)
            {
                return new("document_conflict");
            }

            var next = (action, document.Status) switch
            {
                ("approve", "draft") when document.Lines.Count > 0 => "approved",
                ("receive", "approved") => "received",
                ("cancel", "draft" or "approved") => "cancelled",
                _ => null,
            };
            if (next is null)
            {
                return new("document_conflict");
            }
            if (next == "received")
            {
                var status = await ReceiveAsync(transaction, branchId, subject, document, cancel);
                if (status != "created")
                {
                    return new(status);
                }
            }
            await ExecuteAsync(transaction, cancel, """
                UPDATE accounts.purchase_document SET status = $3, revision = revision + 1, purchase_id = $4
                WHERE branch_id = $1 AND id = $2
                """, branchId, id, next, OptionalId(next == "received" ? id : null));
            return new("created", await ReadDocumentAsync(transaction, branchId, id, cancel));
        }, cancel);

    private async Task<string> ReceiveAsync(NpgsqlTransaction transaction, long branchId, string subject,
        PurchaseDocument document, CancellationToken cancel)
    {
        var now = clock.UtcNow();
        long firstPiece = 0;
        foreach (var line in document.Lines)
        {
            var stock = await InventoryStore.ReceiveInTransactionAsync(transaction, subject, branchId,
                new(line.ProductId, line.Id, DecimalValue(line.PhysicalGrams), DecimalValue(line.MetalGrams)), now, cancel);
            if (stock.Status != "created" || stock.Value is not { } received)
            {
                return stock.Status == "replayed" ? "receipt_conflict" : stock.Status;
            }
            if (firstPiece == 0)
            {
                firstPiece = received.Id;
            }
            await ExecuteAsync(transaction, cancel, """
                UPDATE accounts.purchase_document_line SET piece_id = $4
                WHERE branch_id = $1 AND document_id = $2 AND id = $3
                """, branchId, document.Id, line.Id, received.Id);
        }
        return await accounts.RecordPurchaseAsync(transaction, subject, branchId, document.Id, document.Id,
            document.SupplierId, firstPiece, DecimalValue(document.Total), DecimalValue(document.CashAmount), now, cancel);
    }

    public Task<AccountResult<PurchaseDocument>> ReturnAsync(string subject, long branchId, Guid id, Guid lineId, CancellationToken cancel) =>
        accounts.InBranchAsync<PurchaseDocument>(subject, branchId, p => p.CanPurchase, async (transaction, _) =>
        {
            var document = await ReadDocumentAsync(transaction, branchId, id, cancel);
            var line = document?.Lines.Find(row => row.Id == lineId);
            if (document is null || line is null)
            {
                return new("not_found");
            }
            if (line.Returned)
            {
                return new("replayed", document);
            }
            if (document.Status != "received" || line.Barcode is null)
            {
                return new("document_conflict");
            }
            if (!line.Available)
            {
                return new("piece_unavailable");
            }

            var returnId = Guid.NewGuid();
            var now = clock.UtcNow();
            await using var write = Command(transaction, """
                INSERT INTO accounts.purchase_return (branch_id, id, purchase_id, line_id, piece_id, actor_subject, occurred_at)
                SELECT branch_id, $4, document_id, id, piece_id, $5, $6 FROM accounts.purchase_document_line
                WHERE branch_id = $1 AND document_id = $2 AND id = $3 RETURNING piece_id
                """, branchId, id, lineId, returnId, subject, now);
            if (await write.ExecuteScalarAsync(cancel) is not long pieceId)
            {
                return new("piece_unavailable");
            }
            await using var remove = Command(transaction, """
                UPDATE inventory.piece SET supplier_returned = true
                WHERE branch_id = $1 AND id = $2 AND active_sale_id IS NULL AND NOT supplier_returned
                    AND COALESCE(to_jsonb(piece)->>'custody', 'stock') = 'stock'
                """, branchId, pieceId);
            if (await remove.ExecuteNonQueryAsync(cancel) != 1)
            {
                return new("piece_unavailable");
            }
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO inventory.stock_movement (branch_id, piece_id, kind, actor_subject, occurred_at, purchase_return_id)
                VALUES ($1, $2, 'supplier_returned', $3, $4, $5)
                """, branchId, pieceId, subject, now, returnId);
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO accounts.entry (branch_id, id, party_id, kind, unit, amount, is_debit, purchase_id,
                    purchase_return_id, actor_subject, occurred_at)
                VALUES ($1, $2, $3, 'supplier_return', 'TRY', $4, false, $5, $2, $6, $7)
                """, branchId, returnId, document.SupplierId, DecimalValue(line.Cost), id, subject, now);
            return new("created", await ReadDocumentAsync(transaction, branchId, id, cancel));
        }, cancel);

    private static async Task<PurchaseDocument?> ReadDocumentAsync(NpgsqlTransaction transaction, long branchId, Guid id,
        CancellationToken cancel)
    {
        Guid supplier;
        string status;
        int revision;
        decimal cashAmount;
        await using (var command = Command(transaction, """
            SELECT supplier_id, status, revision, cash_amount FROM accounts.purchase_document WHERE branch_id = $1 AND id = $2
            """, branchId, id))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            if (!await reader.ReadAsync(cancel))
            {
                return null;
            }
            supplier = reader.GetGuid(0);
            status = reader.GetString(1);
            revision = reader.GetInt32(2);
            cashAmount = reader.GetDecimal(3);
        }

        await using var lines = Command(transaction, """
            SELECT l.id, l.product_id, p.name, l.fineness, l.physical_grams, l.metal_grams, l.cost, i.barcode,
                   COALESCE(i.supplier_returned, false), i.id IS NOT NULL AND i.active_sale_id IS NULL AND NOT i.supplier_returned
                       AND COALESCE(to_jsonb(i)->>'custody', 'stock') = 'stock'
            FROM accounts.purchase_document_line l
            JOIN inventory.product p ON (p.branch_id, p.id) = (l.branch_id, l.product_id)
            LEFT JOIN inventory.piece i ON (i.branch_id, i.id) = (l.branch_id, l.piece_id)
            WHERE l.branch_id = $1 AND l.document_id = $2 ORDER BY l.position
            """, branchId, id);
        await using var rows = await lines.ExecuteReaderAsync(cancel);
        var result = new List<PurchaseDocumentLine>();
        decimal total = 0;
        while (await rows.ReadAsync(cancel))
        {
            var cost = rows.GetDecimal(6);
            total += cost;
            result.Add(new(rows.GetGuid(0), rows.GetGuid(1), rows.GetString(2), rows.GetInt16(3),
                rows.GetDecimal(4).ToString("F3", CultureInfo.InvariantCulture),
                rows.GetDecimal(5).ToString("F3", CultureInfo.InvariantCulture), CashAmounts.Format(cost),
                rows.IsDBNull(7) ? null : rows.GetString(7), rows.GetBoolean(8), rows.GetBoolean(9)));
        }
        return new(id, supplier, status, revision, CashAmounts.Format(cashAmount), CashAmounts.Format(total), result);
    }

    private static decimal DecimalValue(string value) => decimal.Parse(value, CultureInfo.InvariantCulture);
}

internal sealed record DocumentDraft(Guid Id, int Revision, Guid SupplierId, decimal CashAmount, List<DocumentDraftLine> Lines);
internal sealed record DocumentDraftLine(Guid ProductId, decimal PhysicalGrams, decimal MetalGrams, decimal Cost);
internal sealed record PurchaseDocumentSummary(Guid Id, string SupplierName, string Status, DateTimeOffset CreatedAt);
internal sealed record PurchaseDocument(Guid Id, Guid SupplierId, string Status, int Revision, string CashAmount,
    string Total, List<PurchaseDocumentLine> Lines);
internal sealed record PurchaseDocumentLine(Guid Id, Guid ProductId, string ProductName, short Fineness,
    string PhysicalGrams, string MetalGrams, string Cost, string? Barcode, bool Returned, bool Available);
