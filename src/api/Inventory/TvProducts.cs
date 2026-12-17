using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Inventory;

internal sealed record TvChange(bool Enabled, Guid Revision, byte[][]? Photos);

internal static partial class InventoryEndpoints
{
    private static void MapTv(WebApplication app, RouteGroupBuilder group)
    {
        group.MapGet("/tv", (long branchId, HttpContext context) =>
            UseStoreAsync(context, (store, subject, token) => store.TvAsync(subject, branchId, null, null, token)));
        group.MapGet("/tv/{id:guid}", (long branchId, Guid id, HttpContext context) =>
            UseStoreAsync(context, (store, subject, token) => store.TvAsync(subject, branchId, id, null, token)));
        group.MapPost("/tv/{id:guid}", (long branchId, Guid id, TvChange change, HttpContext context) =>
            UseStoreAsync(context, (store, subject, token) =>
            {
                if (change.Photos is not { Length: >= 1 and <= 3 } ||
                    change.Photos.Any(p => p is not { Length: >= 32 and <= 1000000 } ||
                        p[0] != 255 || p[1] != 216 || p[2] != 255 || p[^2] != 255 || p[^1] != 217))
                    return Task.FromResult(Results.BadRequest(new { status = "invalid_photos" }));
                return store.TvAsync(subject, branchId, id, change, token);
            })).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(4100000));

        const string feed = "/api/v2/public/stores/{slug}/tv";
        app.MapGet(feed, (string slug, HttpContext context) => PublicTv(slug, null, 0, context));
        app.MapGet(feed + "/{revision:guid}/{angle:int:min(1):max(3)}",
            (string slug, Guid revision, int angle, HttpContext context) => PublicTv(slug, revision, angle, context));
    }

    private static async Task<IResult> PublicTv(string slug, Guid? revision, int angle, HttpContext context)
    {
        context.Response.Headers.CacheControl = "no-store";
        context.Response.Headers.XContentTypeOptions = "nosniff";
        var store = context.RequestServices.GetService<InventoryStore>();
        if (store is null) return ApiApplication.NotReady();
        try { return await store.FeedAsync(slug, revision, angle, context.RequestAborted); }
        catch (NpgsqlException) { return ApiApplication.NotReady(); }
    }
}

internal sealed partial class InventoryStore
{
    public async Task<IResult> TvAsync(string subject, long branchId, Guid? id, TvChange? change, CancellationToken token)
    {
        await using var connection = await dataSource.OpenConnectionAsync(token);
        await using var tx = await connection.BeginTransactionAsync(token);
        var access = await ScopeAsync(tx, subject, branchId, token);
        if (access is null) return Results.NotFound();
        if (!access.CanWriteCatalog) return Results.Forbid();
        if (id is null)
        {
            await using var list = Command(tx, "SELECT product_id, enabled FROM inventory.tv_product WHERE branch_id = $1", branchId);
            await using var rows = await list.ExecuteReaderAsync(token);
            var settings = new Dictionary<Guid, bool>();
            while (await rows.ReadAsync(token)) settings.Add(rows.GetGuid(0), rows.GetBoolean(1));
            return Results.Ok(settings);
        }

        if (change is null)
        {
            await using var read = Command(tx, """
                SELECT t.enabled, t.revision, t.photos FROM inventory.product p
                LEFT JOIN inventory.tv_product t ON (p.branch_id,p.id) = (t.branch_id,t.product_id)
                WHERE p.branch_id = $1 AND p.id = $2
                """, branchId, id.Value);
            await using var row = await read.ExecuteReaderAsync(token);
            if (!await row.ReadAsync(token)) return Results.NotFound();
            return Results.Ok(row.IsDBNull(0) ? new TvChange(false, Guid.Empty, []) :
                new TvChange(row.GetBoolean(0), row.GetGuid(1), row.GetFieldValue<byte[][]>(2)));
        }

        var revision = Guid.NewGuid();
        await using var save = Command(tx, """
            INSERT INTO inventory.tv_product (branch_id,product_id,revision,enabled,photos)
            SELECT branch_id,id,$3,$4,$5 FROM inventory.product WHERE branch_id=$1 AND id=$2
            ON CONFLICT (branch_id,product_id) DO UPDATE
                SET revision=excluded.revision, enabled=excluded.enabled, photos=excluded.photos
                WHERE tv_product.revision=$6
            """, branchId, id.Value, revision, change.Enabled, change.Photos!, change.Revision);
        if (await save.ExecuteNonQueryAsync(token) == 0)
            return Results.Conflict(new { status = "reload_product" });
        await tx.CommitAsync(token);
        return Results.Ok(new { revision });
    }

    public async Task<IResult> FeedAsync(string slug, Guid? revision, int angle, CancellationToken token)
    {
        await using var connection = await dataSource.OpenConnectionAsync(token);
        await using var tx = await connection.BeginTransactionAsync(token);
        await using var read = Command(tx, "SELECT * FROM inventory.tv_feed($1,$2,$3)", slug, OptionalId(revision), angle);
        await using var rows = await read.ExecuteReaderAsync(token);
        if (revision.HasValue)
            return await rows.ReadAsync(token) && !rows.IsDBNull(4)
                ? Results.Bytes(rows.GetFieldValue<byte[]>(4), "image/jpeg") : Results.NotFound();

        var items = new List<object>();
        while (await rows.ReadAsync(token))
            items.Add(new { revision = rows.GetGuid(0), name = rows.GetString(1),
                priceTry = rows.GetDecimal(2), frames = rows.GetInt32(3) });
        return Results.Ok(items);
    }
}
