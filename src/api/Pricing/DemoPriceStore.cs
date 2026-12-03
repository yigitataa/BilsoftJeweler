namespace Bilsoft.Kuyumculuk.Api.Pricing;

// Testlerde tek şubenin son yayınını ve makasını süreç belleğinde saklar.
public sealed class DemoPriceStore(TimeProvider clock, decimal initialSpread)
{
    public const string Slug = "demo";
    public const string Symbol = PricePresentation.Symbol;
    public const string Direction = PricePresentation.Direction;

    // Kur kabulü, makas değişikliği ve okuma aynı kilidi kullanır. Böylece ara durum okunmaz.
    private readonly object gate = new();
    private decimal spread = initialSpread;
    private Publication? publication;

    // Sembol, yön, gözlem sırası ve hesap geçerliyse yeni yayın sürümü oluşturur. Reddedilen teslim false döner.
    internal bool TryAccept(RateSnapshot snapshot)
    {
        lock (gate)
        {
            if (snapshot.Symbol != Symbol || snapshot.Direction != Direction ||
                snapshot.ObservedAt > snapshot.ReceivedAt ||
                snapshot.ObservedAt > DateTimeOffset.MaxValue - PricePresentation.Freshness ||
                (publication is not null && snapshot.ObservedAt <= publication.Snapshot.ObservedAt))
            {
                return false;
            }

            var amount = PriceCalculator.Calculate(snapshot.RawAmount, snapshot.Unit, spread);
            if (amount is null)
            {
                return false;
            }

            publication = new Publication(snapshot, amount.Value, (publication?.Version ?? 0) + 1);
            return true;
        }
    }

    // Aynı değer için mevcut yayını korur. Yayın varsa aynı kurla yeniden hesaplar ve hesaplanamıyorsa false döner.
    public bool TrySetSpread(decimal nextSpread)
    {
        lock (gate)
        {
            if (spread == nextSpread)
            {
                return true;
            }

            if (publication is not null)
            {
                var snapshot = publication.Snapshot;
                var amount = PriceCalculator.Calculate(snapshot.RawAmount, snapshot.Unit, nextSpread);
                if (amount is null)
                {
                    return false;
                }

                publication = new Publication(snapshot, amount.Value, publication.Version + 1);
            }

            spread = nextSpread;
            return true;
        }
    }

    // O anki saatle güncelliği değerlendirip kalıcı deponun kullandığı kamu yanıt biçimini üretir.
    public PriceResponse Read()
    {
        lock (gate)
        {
            return PricePresentation.Build(clock.GetUtcNow(), publication is null ? null : new PricePublication(
                publication.Amount, publication.Version, publication.Snapshot.ObservedAt, publication.Snapshot.ReceivedAt));
        }
    }

    // Bellek içi sürüm, hesaplanan tutar ve dayandığı kur olayını birlikte taşır.
    private sealed record Publication(RateSnapshot Snapshot, decimal Amount, long Version);
}
