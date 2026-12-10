using System.Globalization;
using System.Text.Json;
using Bilsoft.Kuyumculuk.Api.Accounts;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;
using NpgsqlTypes;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.StockOperations;

internal sealed partial class StockOperationsStore
{
    public Task<StockOpsResult<OpeningPreview>> PreviewOpeningAsync(string subject, long branch, OpeningFiles files, CancellationToken cancel) =>
        InBranchAsync<OpeningPreview>(subject, branch, a => a.CanImport, async (transaction, _) =>
            new("found", (await PrepareOpeningAsync(transaction, branch, files, clock.UtcNow(), cancel)).Preview), cancel);

    public Task<StockOpsResult<OpeningPreview>> ApplyOpeningAsync(string subject, long branch, OpeningFiles files, string token,
        CancellationToken cancel) =>
        InBranchAsync<OpeningPreview>(subject, branch, a => a.CanImport, async (transaction, _) =>
        {
            var now = clock.UtcNow();
            var plan = await PrepareOpeningAsync(transaction, branch, files, now, cancel);
            if (plan.Preview.PackageId is not null) return new("replayed", plan.Preview);
            if (plan.Preview.Rows.Any(row => row.Status is "invalid" or "duplicate")) return new("invalid_package", plan.Preview);
            if (plan.Preview.Token != token) return new("preview_changed", plan.Preview);

            var id = Guid.NewGuid();
            var saved = plan.Preview with { PackageId = id };
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO stock_ops.import_package (branch_id,id,fingerprint,preview,actor,applied_at)
                VALUES ($1,$2,$3,$4::jsonb,$5,$6)
                """, branch, id, plan.Fingerprint, JsonSerializer.Serialize(saved, Json), subject, now);

            var products = new Dictionary<string, Guid>();
            var parties = new Dictionary<(string Kind, string Name), Guid>();
            foreach (var line in plan.Lines)
            {
                var source = line.Source;
                var existing = line.Match;
                Guid? productId = null, dayId = null, partyId = null, entryId = null;
                long? pieceId = null;
                var created = existing.Status == "new";

                if (source.Product is { } product)
                {
                    productId = existing.Id ??
                        (await InventoryStore.CreateProductInTransactionAsync(transaction, branch, product, cancel))?.Id;
                    if (productId is null) return new("preview_changed");
                    products[product.Sku] = productId.Value;
                }
                else if (source.Piece is { } piece)
                {
                    pieceId = existing.PieceId;
                    if (pieceId is null)
                    {
                        var inventoryProduct = existing.Parent ?? products[piece.Sku];
                        var receipt = await InventoryStore.ReceiveInTransactionAsync(transaction, subject, branch,
                            new(inventoryProduct, Guid.NewGuid(), piece.Physical, piece.Metal), now, cancel);
                        if (receipt.Status != "created" || receipt.Value is null) return new("preview_changed");
                        pieceId = receipt.Value.Id;
                    }
                }
                else if (source.Cash is { } opening)
                {
                    dayId = existing.Id;
                    if (dayId is null)
                    {
                        var day = await CashStore.OpenInTransactionAsync(transaction, subject, branch, opening, now, cancel);
                        if (day.Value is null) return new("preview_changed");
                        dayId = day.Value.Id;
                    }
                }
                else if (source.Account is { } account)
                {
                    var key = (account.PartyKind, account.Name);
                    partyId = existing.Parent ?? (parties.TryGetValue(key, out var prior) ? prior : null);
                    if (partyId is null)
                    {
                        partyId = Guid.NewGuid();
                        if (!await AccountStore.InsertPartyAsync(transaction, branch, subject,
                            new(partyId.Value, account.PartyKind, account.Name), cancel)) return new("preview_changed");
                    }
                    parties[key] = partyId.Value;
                    entryId = existing.Id;
                    if (entryId is null)
                    {
                        entryId = Guid.NewGuid();
                        await AccountStore.AppendAsync(transaction, branch, subject, now,
                            new(entryId.Value, partyId.Value, "opening", account.Unit, account.Amount, account.Debit), cancel);
                    }
                }
                await ExecuteAsync(transaction, cancel, """
                    INSERT INTO stock_ops.import_line (branch_id,package_id,kind,line_number,source_key,created,product_id,
                                                       piece_id,day_id,party_id,entry_id)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                    """, branch, id, source.Kind, source.Line, source.Key, created, OptionalId(productId),
                    new NpgsqlParameter<long?> { NpgsqlDbType = NpgsqlDbType.Bigint, TypedValue = pieceId },
                    OptionalId(dayId), OptionalId(partyId), OptionalId(entryId));
            }
            return new("created", saved);
        }, cancel, write: true);

    private static async Task<OpeningPlan> PrepareOpeningAsync(NpgsqlTransaction transaction, long branch, OpeningFiles files,
        DateTimeOffset now, CancellationToken cancel)
    {
        var parsed = OpeningCsv.Parse(files);
        // Upload order and column positions have no effect on the identity of a valid package.
        var fingerprint = Digest(parsed.Rows.OrderBy(row => row.Kind, StringComparer.Ordinal).ThenBy(row => row.Key, StringComparer.Ordinal)
            .Select(row => new { row.Kind, row.Key, row.Error, row.Product, row.Piece, row.Cash, row.Account }).ToArray());
        if (parsed.Rows.All(row => row.Error is null))
        {
            await using var prior = Command(transaction, """
                SELECT preview::text FROM stock_ops.import_package WHERE branch_id = $1 AND fingerprint = $2
                """, branch, fingerprint);
            if (await prior.ExecuteScalarAsync(cancel) is string json)
                return new(fingerprint, JsonSerializer.Deserialize<OpeningPreview>(json, Json)!, []);
        }

        var today = CashClock.BusinessDate(now);
        Dictionary<string, (ProductInput Product, Guid? Id)> catalog = new(StringComparer.Ordinal);
        List<OpeningPlanLine> lines = [];
        foreach (var row in parsed.Rows)
        {
            if (row.Error is { } error)
            {
                lines.Add(new(row, new(error == "duplicate_row" ? "duplicate" : "invalid", error)));
                continue;
            }

            OpeningMatch match;
            if (row.Product is { } product)
            {
                var existing = await FindProductAsync(transaction, branch, product.Sku, cancel);
                match = existing switch
                {
                    null => new("new"),
                    { Product: var details } when details == product => new("matched", Id: existing.Id),
                    _ => new("invalid", "product_differs")
                };
                if (match.Status != "invalid") catalog.Add(product.Sku, (product, match.Id));
            }
            else if (row.Piece is { } piece)
            {
                if (!catalog.TryGetValue(piece.Sku, out var details))
                {
                    var existing = await FindProductAsync(transaction, branch, piece.Sku, cancel);
                    if (existing is not null) catalog.Add(piece.Sku, (existing.Product, existing.Id));
                }
                match = catalog.TryGetValue(piece.Sku, out details)
                    ? await MatchPieceAsync(transaction, branch, row.Key, piece, details.Id, details.Product.Fineness, cancel)
                    : new("invalid", "unknown_sku");
            }
            else if (row.Cash is { } cash)
            {
                match = await MatchCashAsync(transaction, branch, today, cash, cancel);
            }
            else
            {
                match = await MatchAccountAsync(transaction, branch, row.Account!, cancel);
            }
            lines.Add(new(row, match));
        }

        var version = await ReadOpeningVersionAsync(transaction, branch, cancel);
        var token = Digest(new { branch, today, fingerprint, version, matches = lines.Select(line => line.Match) });
        return new(fingerprint, new(BranchText(branch), today, token, null, parsed.Columns,
            lines.Select(line => new OpeningRow(line.Source.Kind, line.Source.Line, line.Source.Key,
                line.Match.Status, line.Match.Problem, line.Source.Values)).ToList(), TotalOpening(lines)), lines);
    }

    private static async Task<string> ReadOpeningVersionAsync(NpgsqlTransaction transaction, long branch, CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT concat_ws(':',
                (SELECT count(*) FROM inventory.product WHERE branch_id = $1),
                (SELECT COALESCE(max(id),0) FROM inventory.stock_movement WHERE branch_id = $1),
                (SELECT count(*) FROM accounts.party WHERE branch_id = $1),
                (SELECT COALESCE(max(sequence),0) FROM accounts.entry WHERE branch_id = $1),
                (SELECT count(*) FROM cash.register_day WHERE branch_id = $1),
                (SELECT count(*) FROM cash.movement WHERE branch_id = $1),
                (SELECT COALESCE(max(reopened_at), '-infinity'::timestamptz) FROM cash.register_reopening WHERE branch_id = $1),
                (SELECT COALESCE(max(closed_at), '-infinity'::timestamptz) FROM cash.register_day WHERE branch_id = $1))
            """, branch);
        return (string)(await command.ExecuteScalarAsync(cancel))!;
    }

    private static async Task<OpeningProduct?> FindProductAsync(NpgsqlTransaction transaction, long branch, string sku, CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT id,name,category,fineness,sale_price_try FROM inventory.product WHERE branch_id = $1 AND sku = $2
            """, branch, sku);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? new(reader.GetGuid(0),
            new(sku, reader.GetString(1), reader.GetString(2), reader.GetInt16(3), reader.GetDecimal(4))) : null;
    }

    private static async Task<OpeningMatch> MatchPieceAsync(NpgsqlTransaction transaction, long branch, string key, OpeningPiece input,
        Guid? product, short fineness, CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT i.id, i.product_id, i.physical_grams, i.metal_grams
            FROM stock_ops.import_line l JOIN inventory.piece i ON (i.branch_id,i.id) = (l.branch_id,l.piece_id)
            WHERE l.branch_id = $1 AND l.kind = 'pieces' AND l.created AND l.source_key = $2
            """, branch, key);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        if (!await reader.ReadAsync(cancel)) return new("new", Parent: product, Fineness: fineness);
        return reader.GetGuid(1) == product && reader.GetDecimal(2) == input.Physical && reader.GetDecimal(3) == input.Metal
            ? new("matched", PieceId: reader.GetInt64(0), Fineness: fineness)
            : new("invalid", "source_piece_differs");
    }

    private static async Task<OpeningMatch> MatchCashAsync(NpgsqlTransaction transaction, long branch, DateOnly today, decimal amount,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT id,business_date,opening_amount FROM cash.register_day
            WHERE branch_id = $1 AND (closed_at IS NULL OR business_date = $2)
            ORDER BY (closed_at IS NULL) DESC LIMIT 1
            """, branch, today);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        if (!await reader.ReadAsync(cancel)) return new("new");
        return reader.GetFieldValue<DateOnly>(1) == today && reader.GetDecimal(2) == amount
            ? new("matched", Id: reader.GetGuid(0)) : new("invalid", "cash_opening_exists");
    }

    private static async Task<OpeningMatch> MatchAccountAsync(NpgsqlTransaction transaction, long branch, OpeningAccount account,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT p.id,e.id,e.amount,e.is_debit
            FROM accounts.party p LEFT JOIN accounts.entry e ON (e.branch_id,e.party_id) = (p.branch_id,p.id)
                AND e.kind = 'opening' AND e.unit = $4
            WHERE p.branch_id = $1 AND p.kind = $2 AND p.name = $3 LIMIT 2
            """, branch, account.PartyKind, account.Name, account.Unit);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        if (!await reader.ReadAsync(cancel)) return new("new");
        var party = reader.GetGuid(0);
        var opening = Id(reader, 1);
        var same = opening is not null && reader.GetDecimal(2) == account.Amount && reader.GetBoolean(3) == account.Debit;
        if (await reader.ReadAsync(cancel)) return new("invalid", "ambiguous_account");
        return opening is null ? new("new", Parent: party) :
            same ? new("matched", Id: opening, Parent: party) : new("invalid", "account_opening_exists");
    }

    private static OpeningTotals TotalOpening(List<OpeningPlanLine> lines)
    {
        var valid = lines.Where(line => line.Match.Status is "new" or "matched").ToList();
        var stock = valid.Where(line => line.Source.Piece is not null).ToList();
        var accounts = valid.Select(line => line.Source.Account).OfType<OpeningAccount>().ToList();
        decimal Balance(string kind, string unit) => accounts.Where(row => row.PartyKind == kind && row.Unit == unit)
            .Sum(row => row.Debit ? row.Amount : -row.Amount);
        return new(valid.Count(line => line.Source.Product is not null), stock.Count,
            stock.Sum(line => line.Source.Piece!.Physical).ToString("F3", CultureInfo.InvariantCulture),
            stock.Sum(line => line.Source.Piece!.Metal).ToString("F3", CultureInfo.InvariantCulture),
            stock.Sum(line => line.Source.Piece!.Metal * line.Match.Fineness / 1000).ToString("F6", CultureInfo.InvariantCulture),
            CashAmounts.Format(valid.Sum(line => line.Source.Cash ?? 0)), CashAmounts.Format(Balance("customer", "TRY")),
            CashAmounts.Format(Balance("supplier", "TRY")), Balance("customer", "FINE_GRAM").ToString("F6", CultureInfo.InvariantCulture),
            Balance("supplier", "FINE_GRAM").ToString("F6", CultureInfo.InvariantCulture));
    }

    private sealed record OpeningMatch(string Status, string? Problem = null, Guid? Id = null, Guid? Parent = null, long? PieceId = null,
        short Fineness = 0);
    private sealed record OpeningProduct(Guid Id, ProductInput Product);
    private sealed record OpeningPlanLine(OpeningSource Source, OpeningMatch Match);
    private sealed record OpeningPlan(string Fingerprint, OpeningPreview Preview, List<OpeningPlanLine> Lines);
}

internal sealed record OpeningRow(string Kind, int Line, string SourceKey, string Status, string? Problem, string[] Values);
internal sealed record OpeningTotals(int Products, int Pieces, string PhysicalGrams, string MetalGrams, string FineGrams, string CashTry,
    string CustomerTry, string SupplierTry, string CustomerFineGrams, string SupplierFineGrams);
internal sealed record OpeningPreview(string Branch, DateOnly BusinessDate, string Token, Guid? PackageId, List<OpeningColumns> Columns,
    List<OpeningRow> Rows, OpeningTotals Totals);
