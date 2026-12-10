using Bilsoft.Kuyumculuk.Api.Payments;

namespace Bilsoft.Kuyumculuk.Api.Documents;

internal sealed record BillingParty(string? Kind, string? Name, string? GivenName, string? FamilyName, string? TaxId,
    string? TaxOffice, string? Street, string? District, string? City, string? Country, string? Mailbox)
{
    internal static readonly BillingParty Individual = new("individual", null, null, null, null, null, null, null, null, "TR", null);

    internal BillingParty? Normalize()
    {
        var result = new BillingParty(Kind, Clean(Name), Clean(GivenName), Clean(FamilyName), Clean(TaxId), Clean(TaxOffice),
            Clean(Street), Clean(District), Clean(City), Clean(Country), Clean(Mailbox));
        return Kind is "individual" or "company" &&
            new[] { result.Name, result.GivenName, result.FamilyName, result.TaxOffice, result.Street, result.District,
                result.City, result.Mailbox }.All(value => value is null || value.Length <= 160 && !value.Any(char.IsControl)) &&
            (result.Country is null || result.Country.Length == 2 && result.Country.All(c => c is >= 'A' and <= 'Z')) &&
            (result.TaxId is null || result.TaxId.Length == (Kind == "individual" ? 11 : 10) && result.TaxId.All(char.IsAsciiDigit))
            ? result : null;
    }

    internal bool IsComplete(bool mailbox) => TaxId is not null && Street is not null && District is not null &&
        City is not null && Country is not null && (!mailbox || Mailbox?.StartsWith("urn:mail:", StringComparison.Ordinal) == true &&
            Mailbox.Length > 9 && !Mailbox.Any(char.IsWhiteSpace)) &&
        (Kind == "individual" ? GivenName is not null && FamilyName is not null : Name is not null && TaxOffice is not null);

    internal static string? Clean(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}

internal sealed record ReceiptStyle(string StoreName, string? Contact, string? Logo, string Paper, int FontSize)
{
    internal bool IsValid() => StoreName is { Length: >= 1 and <= 120 } && !StoreName.Any(char.IsControl) &&
        (Contact is null || Contact.Length <= 240 && !Contact.Any(char.IsControl)) &&
        Paper is "58mm" or "80mm" or "a4" && FontSize is >= 9 and <= 18 && ValidLogo(Logo);

    private static bool ValidLogo(string? value)
    {
        if (value is null)
        {
            return true;
        }
        const string png = "data:image/png;base64,";
        const string jpeg = "data:image/jpeg;base64,";
        var isPng = value.StartsWith(png, StringComparison.Ordinal);
        var prefixSize = isPng ? png.Length : jpeg.Length;
        if (value.Length > 150_000 || (!isPng && !value.StartsWith(jpeg, StringComparison.Ordinal)))
        {
            return false;
        }
        var bytes = new byte[(value.Length - prefixSize) * 3 / 4];
        return Convert.TryFromBase64Chars(value.AsSpan(prefixSize), bytes, out var written) &&
            (isPng ? written >= 8 && bytes.AsSpan(0, 8).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }) :
                written >= 3 && bytes[0] == 255 && bytes[1] == 216 && bytes[2] == 255);
    }
}
internal sealed record DocumentSettings(ReceiptStyle Receipt, BillingParty? Issuer);
internal sealed record ReceiptItem(string Description, string Reference, string Quantity, string Unit, string Amount);
internal sealed record ReceiptData(string Kind, Guid Id, Guid SourceId, DateTimeOffset OccurredAt, string? PartyName,
    string Total, string Unit, List<ReceiptItem> Items, List<PaymentLine> Payments, string? SourceTotal = null,
    string? SourceBalance = null, Guid? RefundId = null, CustodyReceipt? Custody = null);
internal sealed record CustodyReceipt(string Holder, string Note, string Actor, string? PhysicalGrams, string? MetalGrams, short? Fineness);
internal sealed record PrintableReceipt(ReceiptStyle Style, ReceiptData Receipt);
internal sealed record InvoiceSnapshot(BillingParty Issuer, BillingParty Customer, ReceiptData Sale, DateOnly IssueDate,
    string Currency);
internal sealed record OutgoingDocument(Guid Id, Guid SaleId, string Kind, string State, InvoiceSnapshot Snapshot,
    DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt, string? ProviderNumber, string? ErrorCode, Guid? RefundId)
{
    public bool Test => true;
}
internal sealed record DocumentView(bool TestEnabled, OutgoingDocument? Document, Guid? SaleRefundId);
internal sealed record IncomingDocument(Guid Id, string Number, Guid PurchaseId, Guid SupplierId, string SupplierName,
    string Amount, DateOnly IssueDate, DateTimeOffset LinkedAt)
{
    public bool Test => true;
}
internal sealed record IncomingInput(Guid Id, string? Number, string? Amount, DateOnly IssueDate);
internal sealed record IncomingView(bool TestEnabled, IncomingDocument? Document);
