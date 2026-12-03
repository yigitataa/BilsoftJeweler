namespace Bilsoft.Kuyumculuk.Api.Pricing;

// Kamu fiyat yanıtı, sunucu saatini ve fiyat satırlarını birlikte taşır.
public sealed record PriceResponse(DateTimeOffset ServerTime, IReadOnlyList<PublishedPrice> Prices);

// Tarayıcının okuduğu fiyat sözleşmesi. Yayın yoksa tutar, sürüm ve zaman alanları null olur.
public sealed record PublishedPrice(
    string Symbol,
    string? Amount,
    string Unit,
    string Direction,
    string Status,
    long? PublicationVersion,
    DateTimeOffset? ObservedAt,
    DateTimeOffset? ReceivedAt,
    DateTimeOffset? FreshUntil);
