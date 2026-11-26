namespace Bilsoft.Kuyumculuk.Api.Pricing;

public sealed record PriceResponse(DateTimeOffset ServerTime, IReadOnlyList<PublishedPrice> Prices);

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
