using System.Globalization;
using System.Security.Claims;
using System.Text.RegularExpressions;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Inventory;

internal static partial class InventoryEndpoints
{
    private const string Prefix = "/api/v1/admin/branches/{branchId:long}/inventory";

    public static void MapInventoryEndpoints(this WebApplication app)
    {
        var group = app.MapGroup(Prefix).RequireAuthorization();
        group.MapGet("", ReadAsync);
        MapTv(app, group);
        group.MapGet("/pieces/{barcode}", FindAsync);
        group.MapGet("/pieces/{barcode}/label", ReadLabelAsync);
        group.MapPost("/products", CreateAsync);
        group.MapPost("/pieces", ReceiveAsync);
    }

    private static Task<IResult> ReadAsync(long branchId, HttpContext context) =>
        UseStoreAsync(context, async (store, subject, cancel) =>
            await store.ReadAsync(subject, branchId, cancel) is { } inventory
                ? Results.Ok(inventory) : Results.NotFound());

    private static Task<IResult> FindAsync(long branchId, string barcode, HttpContext context) =>
        ReadPieceAsync(branchId, barcode, context, label: false);

    private static Task<IResult> ReadLabelAsync(long branchId, string barcode, HttpContext context) =>
        ReadPieceAsync(branchId, barcode, context, label: true);

    private static Task<IResult> ReadPieceAsync(long branchId, string barcode, HttpContext context, bool label) =>
        UseStoreAsync(context, async (store, subject, cancel) =>
        {
            var code = NormalizeBarcode(barcode);
            if (code is null)
            {
                return Results.BadRequest(new { status = "invalid_barcode" });
            }

            return Result(await store.FindAsync(subject, branchId, code, label, cancel));
        });

    private static Task<IResult> CreateAsync(long branchId, ProductRequest request, HttpContext context) =>
        UseStoreAsync(context, async (store, subject, cancel) =>
        {
            var sku = NormalizeSku(request.Sku);
            var name = request.Name?.Trim();
            var category = request.Category?.Trim();
            if (sku is null || name is not { Length: > 0 and <= 120 } ||
                category is not { Length: > 0 and <= 60 } || request.Fineness is not (> 0 and <= 1000) ||
                !TryPositiveDecimal(request.SalePriceTry, 10, 2, out var price) ||
                name.Any(char.IsControl) || category.Any(char.IsControl))
            {
                return Results.BadRequest(new { status = "invalid_product" });
            }

            var result = await store.CreateProductAsync(subject, branchId,
                new(sku, name, category, request.Fineness.Value, price), cancel);
            return Result(result);
        });

    private static Task<IResult> ReceiveAsync(long branchId, ReceiptRequest request, HttpContext context) =>
        UseStoreAsync(context, async (store, subject, cancel) =>
        {
            if (request.ProductId == Guid.Empty || request.RequestId == Guid.Empty ||
                !TryPositiveDecimal(request.PhysicalGrams, 9, 3, out var physical) ||
                !TryPositiveDecimal(request.MetalGrams, 9, 3, out var metal) || metal > physical)
            {
                return Results.BadRequest(new { status = "invalid_receipt" });
            }

            var result = await store.ReceiveAsync(subject, branchId,
                new(request.ProductId, request.RequestId, physical, metal), cancel);
            return Result(result);
        });

    private static async Task<IResult> UseStoreAsync(HttpContext context,
        Func<InventoryStore, string, CancellationToken, Task<IResult>> action)
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = context.User.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }

        var store = context.RequestServices.GetService<InventoryStore>();
        if (store is null)
        {
            return ApiApplication.NotReady();
        }

        try
        {
            return await action(store, subject, context.RequestAborted);
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private static IResult Result<T>(InventoryResult<T> result) where T : class => result.Status switch
    {
        "created" => Results.Json(result.Value, statusCode: StatusCodes.Status201Created),
        "found" or "replayed" => Results.Ok(result.Value),
        "forbidden" => Results.StatusCode(StatusCodes.Status403Forbidden),
        "not_found" => Results.NotFound(),
        "duplicate_sku" or "receipt_conflict" => Results.Conflict(new { result.Status }),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError)
    };

    internal static bool TryPositiveDecimal(string? input, int wholeDigits, int fractionDigits, out decimal value)
    {
        value = 0;
        if (input is null || input.Length > wholeDigits + 1 + fractionDigits || !DecimalFormat().IsMatch(input))
        {
            return false;
        }

        var dot = input.IndexOf('.');
        return (dot < 0 ? input.Length <= wholeDigits : dot <= wholeDigits && input.Length - dot - 1 <= fractionDigits) &&
            decimal.TryParse(input, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out value) && value > 0;
    }

    internal static string? NormalizeSku(string? input)
    {
        var sku = input?.Trim().ToUpperInvariant();
        return sku is not null && SkuFormat().IsMatch(sku) ? sku : null;
    }

    [GeneratedRegex(@"\A[A-Z0-9][A-Z0-9._-]{0,39}\z")]
    private static partial Regex SkuFormat();

    [GeneratedRegex(@"\ABK-D[0-9]{6}(?:[0-9]{2}){0,3}\z")]
    private static partial Regex BarcodeFormat();

    internal static string? NormalizeBarcode(string? value)
    {
        var code = value?.Trim().ToUpperInvariant();
        return code is not null && BarcodeFormat().IsMatch(code) ? code : null;
    }

    [GeneratedRegex(@"\A[0-9]+(?:\.[0-9]+)?\z")]
    private static partial Regex DecimalFormat();

    private sealed record ProductRequest(string? Sku, string? Name, string? Category, short? Fineness, string? SalePriceTry);
    private sealed record ReceiptRequest(Guid ProductId, Guid RequestId, string? PhysicalGrams, string? MetalGrams);
}
