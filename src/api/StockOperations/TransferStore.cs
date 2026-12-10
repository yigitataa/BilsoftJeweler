using System.Data;
using System.Globalization;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.StockOperations;

internal sealed partial class StockOperationsStore
{
    private const string TransferColumns = """
        t.id, t.source_id, a.slug, t.target_id, b.slug, t.created_at, t.created_by,
        t.sent_at, t.sent_by, t.received_at, t.received_by
        """;
    private const string TransferFrom = """
        FROM stock_ops.transfer t JOIN pricing.branch a ON a.id = t.source_id JOIN pricing.branch b ON b.id = t.target_id
        """;

    public Task<StockOpsResult<List<StockBranch>>> TransferTargetsAsync(string subject, long branch, CancellationToken cancel) =>
        InBranchAsync<List<StockBranch>>(subject, branch, p => p.CanManageStock, async (transaction, _) =>
        {
            await using var command = Command(transaction, """
                SELECT b.id, b.slug FROM pricing.branch_membership m JOIN pricing.branch b ON b.id = m.branch_id
                WHERE m.can_receive_stock AND m.can_write_catalog AND stock_ops.same_business($1, b.id)
                ORDER BY b.slug
                """, branch);
            await using var reader = await command.ExecuteReaderAsync(cancel);
            List<StockBranch> targets = [];
            while (await reader.ReadAsync(cancel)) targets.Add(new(BranchText(reader.GetInt64(0)), reader.GetString(1)));
            return new("found", targets);
        }, cancel);

    public Task<StockOpsResult<List<TransferHeader>>> TransfersAsync(string subject, long branch, CancellationToken cancel) =>
        InBranchAsync<List<TransferHeader>>(subject, branch, null, async (transaction, _) =>
        {
            await using var command = Command(transaction, $"""
                SELECT {TransferColumns} {TransferFrom}
                WHERE $1 IN (t.source_id, t.target_id) ORDER BY t.created_at DESC, t.id
                """, branch);
            await using var reader = await command.ExecuteReaderAsync(cancel);
            List<TransferHeader> transfers = [];
            while (await reader.ReadAsync(cancel)) transfers.Add(ReadTransferHeader(reader));
            return new("found", transfers);
        }, cancel);

    public Task<StockOpsResult<TransferView>> TransferAsync(string subject, long branch, long source, Guid id, CancellationToken cancel) =>
        InBranchAsync<TransferView>(subject, branch, null, async (transaction, _) =>
        {
            var transfer = await FindTransferAsync(transaction, source, id, cancel);
            return transfer is null ? new("not_found") : new("found",
                await ReadTransferAsync(transaction, transfer, source, branch, cancel));
        }, cancel);

    public Task<StockOpsResult<TransferView>> CreateTransferAsync(string subject, long source, long target, Guid id, string[] codes,
        CancellationToken cancel) =>
        WriteTransferAsync(subject, source, source, target, id, async (transaction, header) =>
        {
            var hash = Digest(new { target, codes });
            if (header is not null)
            {
                await using var command = Command(transaction, "SELECT input_hash FROM stock_ops.transfer WHERE (source_id,id) = ($1,$2)", source, id);
                return header.CreatedBy == subject && await command.ExecuteScalarAsync(cancel) is string original && original == hash
                    ? new("replayed", await ReadTransferAsync(transaction, header, source, source, cancel))
                    : new("request_conflict");
            }

            var pieces = new List<long>(codes.Length);
            foreach (var code in codes)
            {
                var match = await InventoryStore.FindByBarcodeAsync(transaction, source, code, cancel);
                if (match is null) return new("piece_not_found");
                if (!match.Piece.Available) return new("piece_unavailable");
                pieces.Add(match.PieceId);
            }
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO stock_ops.transfer (source_id,target_id,id,input_hash,created_by,created_at)
                VALUES ($1,$2,$3,$4,$5,$6)
                """, source, target, id, hash, subject, clock.UtcNow());
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO stock_ops.transfer_line (source_id,target_id,transfer_id,source_piece_id)
                SELECT $1,$2,$3,piece FROM unnest($4::bigint[]) piece
                """, source, target, id, pieces.ToArray());
            var saved = (await FindTransferAsync(transaction, source, id, cancel))!;
            return new("created", await ReadTransferAsync(transaction, saved, source, source, cancel));
        }, cancel);

    public Task<StockOpsResult<TransferView>> MoveTransferAsync(string subject, long selected, long source, Guid id, bool receive,
        CancellationToken cancel) =>
        WriteTransferAsync(subject, selected, source, null, id, async (transaction, header) =>
        {
            if (header is null) return new("not_found");
            var target = long.Parse(header.Target.Id, CultureInfo.InvariantCulture);
            if (selected != (receive ? target : source)) return new("wrong_transfer_branch");
            if (receive ? header.ReceivedAt is not null : header.SentAt is not null)
            {
                return (receive ? header.ReceivedBy : header.SentBy) == subject
                    ? new("replayed", await ReadTransferAsync(transaction, header, source, selected, cancel))
                    : new("invalid_transition");
            }
            if (receive && header.SentAt is null) return new("invalid_transition");

            await SetBranchScopeAsync(transaction, source, cancel);
            var pieces = await ReadTransferPiecesAsync(transaction, source, id, cancel);
            if (pieces.Any(piece => receive ? piece.Custody != "in_transit" : !piece.Sellable)) return new("piece_unavailable");

            await SetBranchScopeAsync(transaction, target, cancel);
            var targetProducts = new Dictionary<string, Guid>();
            foreach (var piece in pieces)
            {
                await using (var collision = Command(transaction, """
                    SELECT EXISTS (SELECT FROM inventory.piece WHERE branch_id = $1 AND barcode = $2 AND custody <> 'transferred')
                    """, target, piece.Barcode))
                {
                    if (await collision.ExecuteScalarAsync(cancel) is true) return new("barcode_conflict");
                }

                if (targetProducts.ContainsKey(piece.Product.Sku)) continue;
                Guid? productId = null;
                await using (var command = Command(transaction,
                    "SELECT id,fineness FROM inventory.product WHERE branch_id = $1 AND sku = $2", target, piece.Product.Sku))
                await using (var rows = await command.ExecuteReaderAsync(cancel))
                {
                    if (await rows.ReadAsync(cancel))
                    {
                        if (rows.GetInt16(1) != piece.Product.Fineness) return new("product_conflict");
                        productId = rows.GetGuid(0);
                    }
                }
                if (receive && productId is null)
                {
                    var product = await InventoryStore.CreateProductInTransactionAsync(transaction, target, piece.Product, cancel);
                    if (product is null) return new("product_conflict");
                    productId = product.Id;
                }
                if (productId is { } key) targetProducts.Add(piece.Product.Sku, key);
            }

            var now = clock.UtcNow();
            await SetBranchScopeAsync(transaction, source, cancel);
            await using var move = Command(transaction, """
                UPDATE inventory.piece i SET custody = $3
                FROM stock_ops.transfer_line l
                WHERE (l.source_id,l.transfer_id) = ($1,$2) AND (i.branch_id,i.id) = (l.source_id,l.source_piece_id)
                    AND i.custody = $4 AND i.active_sale_id IS NULL AND NOT i.supplier_returned
                """, source, id, receive ? "transferred" : "in_transit", receive ? "in_transit" : "stock");
            if (await move.ExecuteNonQueryAsync(cancel) != pieces.Count) return new("piece_unavailable");
            if (!receive)
            {
                await ExecuteAsync(transaction, cancel, """
                    INSERT INTO inventory.stock_movement (branch_id,piece_id,kind,transfer_source_id,transfer_id,actor_subject,occurred_at)
                    SELECT source_id, source_piece_id, 'transfer_out', source_id, transfer_id, $3, $4
                    FROM stock_ops.transfer_line WHERE (source_id,transfer_id) = ($1,$2)
                    """, source, id, subject, now);
                await ExecuteAsync(transaction, cancel, """
                    UPDATE stock_ops.transfer SET sent_by = $3, sent_at = $4 WHERE (source_id,id) = ($1,$2)
                    """, source, id, subject, now);
            }
            else
            {
                await SetBranchScopeAsync(transaction, target, cancel);
                foreach (var piece in pieces)
                {
                    await using var insert = Command(transaction, """
                        INSERT INTO inventory.piece (branch_id,product_id,request_id,fineness,physical_grams,metal_grams,origin_id)
                        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id
                        """, target, targetProducts[piece.Product.Sku], Guid.NewGuid(), piece.Product.Fineness,
                        piece.Physical, piece.Metal, piece.RootId);
                    var landed = (long)(await insert.ExecuteScalarAsync(cancel))!;
                    await using var link = Command(transaction, """
                        UPDATE stock_ops.transfer_line SET target_piece_id = $4
                        WHERE (source_id,transfer_id,source_piece_id) = ($1,$2,$3) AND target_piece_id IS NULL
                        """, source, id, piece.Id, landed);
                    if (await link.ExecuteNonQueryAsync(cancel) != 1) return new("invalid_transition");
                    await ExecuteAsync(transaction, cancel, """
                        INSERT INTO inventory.stock_movement (branch_id,piece_id,kind,transfer_source_id,transfer_id,actor_subject,occurred_at)
                        VALUES ($1,$2,'transfer_in',$3,$4,$5,$6)
                        """, target, landed, source, id, subject, now);
                }
                await ExecuteAsync(transaction, cancel, """
                    UPDATE stock_ops.transfer SET received_by = $3, received_at = $4 WHERE (source_id,id) = ($1,$2)
                    """, source, id, subject, now);
            }
            var saved = (await FindTransferAsync(transaction, source, id, cancel))!;
            return new("created", await ReadTransferAsync(transaction, saved, source, selected, cancel));
        }, cancel);

    private async Task<StockOpsResult<TransferView>> WriteTransferAsync(string subject, long selected, long source, long? requestedTarget,
        Guid id, Func<NpgsqlTransaction, TransferHeader?, Task<StockOpsResult<TransferView>>> action, CancellationToken cancel)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancel);
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, selected, cancel);
        var access = await ReadAccessAsync(transaction, subject, selected, cancel);
        if (access is null) return new("not_found");
        if (!access.CanManageStock) return new("forbidden");
        var header = await FindTransferAsync(transaction, source, id, cancel);
        var target = requestedTarget ?? (header is null ? (long?)null : long.Parse(header.Target.Id, CultureInfo.InvariantCulture));
        if (target is null) return new("not_found");
        if (await ReadAccessAsync(transaction, subject, selected == source ? target.Value : source, cancel) is not { } other)
            return new("not_found");
        if (!other.CanManageStock) return new("forbidden");
        await using var business = Command(transaction, "SELECT stock_ops.same_business($1,$2)", source, target.Value);
        if (await business.ExecuteScalarAsync(cancel) is not true) return new("different_business");

        await CashStore.LockBranchAsync(transaction, Math.Min(source, target.Value), cancel);
        await CashStore.LockBranchAsync(transaction, Math.Max(source, target.Value), cancel);
        header = await FindTransferAsync(transaction, source, id, cancel);
        var result = await action(transaction, header);
        if (result.Status == "created") await transaction.CommitAsync(cancel);
        return result;
    }

    private static async Task<TransferHeader?> FindTransferAsync(NpgsqlTransaction transaction, long source, Guid id, CancellationToken cancel)
    {
        await using var command = Command(transaction, $"""
            SELECT {TransferColumns} {TransferFrom} WHERE (t.source_id,t.id) = ($1,$2)
            """, source, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? ReadTransferHeader(reader) : null;
    }

    private static async Task<TransferView> ReadTransferAsync(NpgsqlTransaction transaction, TransferHeader header, long source, long selected,
        CancellationToken cancel)
    {
        await SetBranchScopeAsync(transaction, source, cancel);
        var pieces = await ReadTransferPiecesAsync(transaction, source, header.Id, cancel);
        await SetBranchScopeAsync(transaction, selected, cancel);
        return new(header, pieces.Select(p => new TransferItem(p.Barcode, p.Product.Sku, p.Product.Name,
            p.Physical.ToString("F3", CultureInfo.InvariantCulture), p.Metal.ToString("F3", CultureInfo.InvariantCulture),
            p.Product.Fineness)).ToList());
    }

    private static async Task<List<TransferPiece>> ReadTransferPiecesAsync(NpgsqlTransaction transaction, long source, Guid id,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT i.id, COALESCE(i.origin_id,i.id), i.barcode, i.physical_grams, i.metal_grams, i.custody, i.sellable,
                   p.sku,p.name,p.category,p.fineness,p.sale_price_try
            FROM stock_ops.transfer_line l
            JOIN inventory.piece i ON (i.branch_id,i.id) = (l.source_id,l.source_piece_id)
            JOIN inventory.product p ON (p.branch_id,p.id) = (i.branch_id,i.product_id)
            WHERE (l.source_id,l.transfer_id) = ($1,$2) ORDER BY i.barcode
            """, source, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        List<TransferPiece> pieces = [];
        while (await reader.ReadAsync(cancel))
            pieces.Add(new(reader.GetInt64(0), reader.GetInt64(1), reader.GetString(2), reader.GetDecimal(3), reader.GetDecimal(4),
                reader.GetString(5), reader.GetBoolean(6), new(reader.GetString(7), reader.GetString(8), reader.GetString(9),
                    reader.GetInt16(10), reader.GetDecimal(11))));
        return pieces;
    }

    private static string BranchText(long id) => id.ToString(CultureInfo.InvariantCulture);
    private static TransferHeader ReadTransferHeader(NpgsqlDataReader reader) => new(reader.GetGuid(0),
        new(BranchText(reader.GetInt64(1)), reader.GetString(2)), new(BranchText(reader.GetInt64(3)), reader.GetString(4)),
        Stamp(reader, 5), reader.GetString(6), OptionalStamp(reader, 7), Text(reader, 8), OptionalStamp(reader, 9), Text(reader, 10));

    private sealed record TransferPiece(long Id, long RootId, string Barcode, decimal Physical, decimal Metal, string Custody, bool Sellable,
        ProductInput Product);
}

internal sealed record StockBranch(string Id, string Slug);
internal sealed record TransferHeader(Guid Id, StockBranch Source, StockBranch Target, DateTimeOffset CreatedAt, string CreatedBy,
    DateTimeOffset? SentAt, string? SentBy, DateTimeOffset? ReceivedAt, string? ReceivedBy)
{
    public string Status => ReceivedAt is not null ? "received" : SentAt is not null ? "sent" : "draft";
}
internal sealed record TransferItem(string Barcode, string Sku, string Name, string PhysicalGrams, string MetalGrams, short Fineness);
internal sealed record TransferView(TransferHeader Header, List<TransferItem> Pieces);
