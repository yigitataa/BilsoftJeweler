using System.Globalization;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Microsoft.VisualBasic.FileIO;

namespace Bilsoft.Kuyumculuk.Api.StockOperations;

internal static class OpeningCsv
{
    private static readonly Dictionary<string, string[]> Headers = new()
    {
        ["products"] = ["sku", "ad", "kategori", "milyem", "satis_tl"],
        ["pieces"] = ["kaynak_kodu", "sku", "fiziksel_gram", "metal_gram"],
        ["cash"] = ["acilis_tl"],
        ["accounts"] = ["tur", "ad", "birim", "yon", "tutar"],
    };

    public static ParsedOpening Parse(OpeningFiles input)
    {
        var contents = new Dictionary<string, string?>
        {
            ["products"] = input.Products, ["pieces"] = input.Pieces, ["cash"] = input.Cash, ["accounts"] = input.Accounts
        };
        List<OpeningColumns> columns = [];
        List<OpeningSource> rows = [];
        foreach (var (kind, csv) in contents)
        {
            if (string.IsNullOrWhiteSpace(csv)) continue;
            var headers = Headers[kind];
            using var parser = new TextFieldParser(new StringReader(csv.TrimStart('\uFEFF')))
            {
                TextFieldType = FieldType.Delimited,
                HasFieldsEnclosedInQuotes = true,
                TrimWhiteSpace = true
            };
            parser.SetDelimiters(";");
            try
            {
                var actual = parser.ReadFields() ?? [];
                if (actual.Length != headers.Length || !actual.ToHashSet(StringComparer.Ordinal).SetEquals(headers))
                {
                    rows.Add(new(kind, 1, "", actual, "invalid_header"));
                    continue;
                }
                var positions = headers.Select(name => Array.IndexOf(actual, name)).ToArray();
                columns.Add(new(kind, headers.Select((name, index) => new OpeningColumn(name, positions[index] + 1)).ToList()));
                while (!parser.EndOfData)
                {
                    if (rows.Count >= 200)
                    {
                        rows.Add(new(kind, 0, "", [], "too_many_rows"));
                        return new(columns, rows);
                    }
                    var sourceLine = (int)parser.LineNumber;
                    var values = parser.ReadFields() ?? [];
                    rows.Add(values.Length == headers.Length
                        ? ParseRow(kind, sourceLine, positions.Select(index => values[index]).ToArray())
                        : new(kind, sourceLine, "", values, "invalid_columns"));
                }
            }
            catch (MalformedLineException error)
            {
                rows.Add(new(kind, (int)error.LineNumber, "", [], "invalid_csv"));
            }
        }
        if (rows.Count == 0) rows.Add(new("package", 0, "", [], "empty_package"));
        var duplicated = rows.Where(row => row.Error is null).GroupBy(row => (row.Kind, row.Key))
            .Where(group => group.Count() > 1).Select(group => group.Key).ToHashSet();
        return new(columns, rows.Select(row => row.Error is null && duplicated.Contains((row.Kind, row.Key))
            ? row with { Error = "duplicate_row" } : row).ToList());
    }

    private static OpeningSource ParseRow(string kind, int line, string[] values)
    {
        switch (kind)
        {
            case "products":
                var sku = InventoryEndpoints.NormalizeSku(values[0]);
                if (sku is not null && ValidText(values[1], 120) && ValidText(values[2], 60) &&
                    short.TryParse(values[3], NumberStyles.None, CultureInfo.InvariantCulture, out var fineness) &&
                    fineness is >= 1 and <= 1000 && TryWeight(values[4], 10, 2, out var price))
                    return new(kind, line, sku, values, Product: new(sku, values[1], values[2], fineness, price));
                break;
            case "pieces":
                var product = InventoryEndpoints.NormalizeSku(values[1]);
                if (product is not null && ValidText(values[0], 80) && TryWeight(values[2], 9, 3, out var physical) &&
                    TryWeight(values[3], 9, 3, out var metal) && metal <= physical)
                    return new(kind, line, values[0], values, Piece: new(product, physical, metal));
                break;
            case "cash":
                if (TryCash(values[0], true, out var opening)) return new(kind, line, "cash", values, Cash: opening);
                break;
            case "accounts":
                var party = values[0] switch { "MUSTERI" => "customer", "TEDARIKCI" => "supplier", _ => null };
                var unit = values[2] switch { "TL" => "TRY", "HAS_GRAM" => "FINE_GRAM", _ => null };
                decimal amount = 0;
                if (party is not null && unit is not null && ValidText(values[1], 120) && values[3] is "BORC" or "ALACAK" &&
                    (unit == "TRY" ? TryCash(values[4], false, out amount) : TryWeight(values[4], 12, 6, out amount)))
                    return new(kind, line, $"{party}/{values[1]}/{unit}", values,
                        Account: new(party, values[1], unit, values[3] == "BORC", amount));
                break;
        }
        return new(kind, line, values[0], values, "invalid_value");
    }

    private static bool ValidText(string text, int max) => text.Length > 0 && text.Length <= max && !text.Any(char.IsControl);
    private static bool TryCash(string text, bool zero, out decimal value) => CashAmounts.TryRead(DecimalText(text), zero, out value);
    private static bool TryWeight(string text, int digits, int scale, out decimal value) =>
        InventoryEndpoints.TryPositiveDecimal(DecimalText(text), digits, scale, out value);
    private static string? DecimalText(string text) => text.Contains('.') ? null : text.Replace(',', '.');
}

internal sealed record OpeningFiles(string? Products, string? Pieces, string? Cash, string? Accounts)
{
    public int Length => (Products?.Length ?? 0) + (Pieces?.Length ?? 0) + (Cash?.Length ?? 0) + (Accounts?.Length ?? 0);
}
internal sealed record OpeningPiece(string Sku, decimal Physical, decimal Metal);
internal sealed record OpeningAccount(string PartyKind, string Name, string Unit, bool Debit, decimal Amount);
internal sealed record OpeningSource(string Kind, int Line, string Key, string[] Values, string? Error = null,
    ProductInput? Product = null, OpeningPiece? Piece = null, decimal? Cash = null, OpeningAccount? Account = null);
internal sealed record OpeningColumn(string Field, int Column);
internal sealed record OpeningColumns(string Kind, List<OpeningColumn> Fields);
internal sealed record ParsedOpening(List<OpeningColumns> Columns, List<OpeningSource> Rows);
