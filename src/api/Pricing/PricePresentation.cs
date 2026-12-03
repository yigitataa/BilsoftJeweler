using System.Globalization;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

// Bellek ve PostgreSQL depoları için ortak sembol, satış yönü, güncellik ve kamu yanıtı.
internal static class PricePresentation
{
    public const string Symbol = "XAU_FINE_GRAM";
    public const string Direction = "SELL";
    public static readonly TimeSpan Freshness = TimeSpan.FromSeconds(90);

    // Yayın yoksa boş fiyat satırı üretir. Varsa tutarı iki ondalıkla ve kültürden bağımsız olarak biçimler.
    public static PriceResponse Build(DateTimeOffset now, PricePublication? publication)
    {
        // Güncellik kaynak zamanından başlar. Süre dolduğunda son fiyat aynı tutar ve sürümle STALE olarak sunulur.
        var price = publication is null
            ? new PublishedPrice(Symbol, null, PriceCalculator.Unit, Direction, "UNAVAILABLE", null, null, null, null)
            : new PublishedPrice(Symbol, publication.Amount.ToString("F2", CultureInfo.InvariantCulture),
                PriceCalculator.Unit, Direction,
                now < publication.ObservedAt + Freshness ? "FRESH" : "STALE",
                publication.Version, publication.ObservedAt, publication.ReceivedAt,
                publication.ObservedAt + Freshness);

        return new PriceResponse(now.ToUniversalTime(), [price]);
    }
}

// Kamu sunumuna gerekli yayın alanları. Kural ve ham kur bu ara kayda girmez.
internal sealed record PricePublication(
    decimal Amount, long Version, DateTimeOffset ObservedAt, DateTimeOffset ReceivedAt);
