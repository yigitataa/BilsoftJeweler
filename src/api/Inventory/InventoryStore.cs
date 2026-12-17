using System.Data;
using System.Globalization;
using System.Text.Json.Serialization;
using Bilsoft.Kuyumculuk.Api.Cash;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Inventory;

internal sealed partial class InventoryStore(NpgsqlDataSource dataSource, CashClock clock)
{
    private const string ProductColumns = "id, sku, name, category, fineness, sale_price_try";
    private const string PieceColumns = """
        piece.product_id, piece.barcode, piece.fineness, piece.physical_grams, piece.metal_grams,
        piece.fine_grams, piece.active_sale_id IS NULL AND NOT piece.supplier_returned
            AND COALESCE(to_jsonb(piece)->>'custody', 'stock') = 'stock',
        piece.supplier_returned, COALESCE(to_jsonb(piece)->>'custody', 'stock')
        """;

    public async Task<InventorySnapshot?> ReadAsync(string subject, long branchId, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken);
        var permissions = await ScopeAsync(transaction, subject, branchId, cancellationToken);
        if (permissions is null)
        {
            return null;
        }

        var products = new List<Product>();
        await using (var command = Command(transaction,
            $"SELECT {ProductColumns} FROM inventory.product WHERE branch_id = $1 ORDER BY sku", branchId))
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
            {
                products.Add(ReadProduct(reader));
            }
        }

        var pieces = new List<StockPiece>();
        await using (var command = Command(transaction,
            $"""
            SELECT {PieceColumns} FROM inventory.piece WHERE branch_id = $1
                AND NOT EXISTS (SELECT FROM inventory.piece newer WHERE newer.branch_id = piece.branch_id
                                AND newer.barcode = piece.barcode AND newer.id > piece.id)
            ORDER BY id DESC
            """, branchId))
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
            {
                pieces.Add(ReadPiece(reader));
            }
        }

        return new(permissions, products, pieces);
    }

    public async Task<InventoryResult<StockPiece>> FindAsync(string subject, long branchId, string barcode,
        bool label, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var permissions = await ScopeAsync(transaction, subject, branchId, cancellationToken);
        if (permissions is null || (label && !permissions.CanWriteCatalog))
        {
            return new(permissions is null ? "not_found" : "forbidden");
        }

        var match = await FindByBarcodeAsync(transaction, branchId, barcode, cancellationToken);
        return match is null ? new("not_found") : new("found", match.Piece with
        {
            ProductName = match.ProductName,
            SalePriceTry = match.SalePrice.ToString("F2", CultureInfo.InvariantCulture)
        });
    }

    internal static async Task<InventoryMatch?> FindByBarcodeAsync(NpgsqlTransaction transaction, long branchId,
        string barcode, CancellationToken cancellationToken)
    {
        await using var command = Command(transaction, $"""
            SELECT {PieceColumns}, piece.id, product.name, product.sale_price_try
            FROM inventory.piece JOIN inventory.product ON (product.branch_id, product.id) = (piece.branch_id, piece.product_id)
            WHERE piece.branch_id = $1 AND piece.barcode = $2 ORDER BY piece.id DESC LIMIT 1
            """, branchId, barcode);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ?
            new(reader.GetInt64(9), ReadPiece(reader), reader.GetString(10), reader.GetDecimal(11)) : null;
    }

    public async Task<InventoryResult<Product>> CreateProductAsync(string subject, long branchId,
        ProductInput input, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var permissions = await ScopeAsync(transaction, subject, branchId, cancellationToken);
        if (permissions?.CanWriteCatalog != true)
        {
            return new(permissions is null ? "not_found" : "forbidden");
        }

        await CashStore.LockBranchAsync(transaction, branchId, cancellationToken);
        var product = await CreateProductInTransactionAsync(transaction, branchId, input, cancellationToken);
        if (product is null) return new("duplicate_sku");
        await transaction.CommitAsync(cancellationToken);
        return new("created", product);
    }

    internal static async Task<Product?> CreateProductInTransactionAsync(NpgsqlTransaction transaction, long branchId,
        ProductInput input, CancellationToken cancel)
    {
        await using var command = Command(transaction, $"""
            INSERT INTO inventory.product (branch_id, id, sku, name, category, fineness, sale_price_try)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (branch_id, sku) DO NOTHING
            RETURNING {ProductColumns}
            """, branchId, Guid.NewGuid(), input.Sku, input.Name, input.Category, input.Fineness, input.SalePrice);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? ReadProduct(reader) : null;
    }

    public async Task<InventoryResult<StockPiece>> ReceiveAsync(string subject, long branchId,
        ReceiptInput input, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var permissions = await ScopeAsync(transaction, subject, branchId, cancellationToken);
        if (permissions?.CanReceiveStock != true)
        {
            return new(permissions is null ? "not_found" : "forbidden");
        }

        await CashStore.LockBranchAsync(transaction, branchId, cancellationToken);
        var result = await ReceiveInTransactionAsync(transaction, subject, branchId, input, clock.UtcNow(), cancellationToken);
        if (result.Status == "created")
        {
            await transaction.CommitAsync(cancellationToken);
        }
        return new(result.Status, result.Value?.Piece);
    }

    internal static async Task<InventoryResult<ReceivedStock>> ReceiveInTransactionAsync(NpgsqlTransaction transaction,
        string subject, long branchId, ReceiptInput input, DateTimeOffset occurredAt, CancellationToken cancellationToken)
    {
        StockPiece? piece = null;
        long pieceId = 0;
        await using (var command = Command(transaction, $"""
            INSERT INTO inventory.piece (branch_id, product_id, request_id, fineness, physical_grams, metal_grams)
            SELECT branch_id, id, $3, fineness, $4, $5 FROM inventory.product
            WHERE branch_id = $1 AND id = $2
            ON CONFLICT (branch_id, request_id) DO NOTHING
            RETURNING {PieceColumns}, id
            """, branchId, input.ProductId, input.RequestId, input.PhysicalGrams, input.MetalGrams))
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
        {
            if (await reader.ReadAsync(cancellationToken))
            {
                piece = ReadPiece(reader);
                pieceId = reader.GetInt64(9);
            }
        }

        if (piece is null)
        {
            // After a concurrent insert, this next statement can see the committed piece and its movement.
            await using var command = Command(transaction, $"""
                SELECT {PieceColumns}, id, physical_grams = $3 AND metal_grams = $4 AND product_id = $5
                FROM inventory.piece WHERE branch_id = $1 AND request_id = $2
                """, branchId, input.RequestId, input.PhysicalGrams, input.MetalGrams, input.ProductId);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            if (!await reader.ReadAsync(cancellationToken))
            {
                return new("not_found");
            }

            return reader.GetBoolean(10) ? new("replayed", new(reader.GetInt64(9), ReadPiece(reader))) : new("receipt_conflict");
        }

        await ExecuteAsync(transaction, cancellationToken, """
            INSERT INTO inventory.stock_movement (branch_id, piece_id, kind, actor_subject, occurred_at)
            VALUES ($1, $2, 'received', $3, $4)
            """, branchId, pieceId, subject, occurredAt);
        return new("created", new(pieceId, piece));
    }

    private static async Task<InventoryPermissions?> ScopeAsync(NpgsqlTransaction transaction, string subject,
        long branchId, CancellationToken cancellationToken)
    {
        await SetSubjectAsync(transaction, subject, cancellationToken);
        await SetBranchScopeAsync(transaction, branchId, cancellationToken);
        await using var command = Command(transaction, """
            SELECT can_write_catalog, can_receive_stock FROM pricing.branch_membership
            WHERE subject = $1 AND branch_id = $2
            """, subject, branchId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? new(reader.GetBoolean(0), reader.GetBoolean(1)) : null;
    }

    private static Product ReadProduct(NpgsqlDataReader reader) => new(reader.GetGuid(0), reader.GetString(1),
        reader.GetString(2), reader.GetString(3), reader.GetInt16(4), Format(reader, 5, "F2"));

    private static StockPiece ReadPiece(NpgsqlDataReader reader) => new(reader.GetGuid(0), reader.GetString(1),
        reader.GetInt16(2), Format(reader, 3, "F3"), Format(reader, 4, "F3"), Format(reader, 5, "0.0000##"),
        reader.GetBoolean(6), SupplierReturned: reader.GetBoolean(7),
        Custody: reader.GetString(8) is "stock" ? null : reader.GetString(8));

    private static string Format(NpgsqlDataReader reader, int index, string format) =>
        reader.GetDecimal(index).ToString(format, CultureInfo.InvariantCulture);
}

internal sealed record InventoryPermissions(bool CanWriteCatalog, bool CanReceiveStock);
internal sealed record InventorySnapshot(InventoryPermissions Permissions, List<Product> Products, List<StockPiece> Pieces);
internal sealed record Product(Guid Id, string Sku, string Name, string Category, short Fineness, string SalePriceTry);
internal sealed record StockPiece(Guid ProductId, string Barcode, short Fineness, string PhysicalGrams, string MetalGrams,
    string FineGrams, bool Available,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ProductName = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SalePriceTry = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool SupplierReturned = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Custody = null);
internal sealed record ReceivedStock(long Id, StockPiece Piece);
internal sealed record InventoryMatch(long PieceId, StockPiece Piece, string ProductName, decimal SalePrice);
internal sealed record ProductInput(string Sku, string Name, string Category, short Fineness, decimal SalePrice);
internal sealed record ReceiptInput(Guid ProductId, Guid RequestId, decimal PhysicalGrams, decimal MetalGrams);
internal sealed record InventoryResult<T>(string Status, T? Value = default) where T : class;
