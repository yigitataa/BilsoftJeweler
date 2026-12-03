namespace Bilsoft.Kuyumculuk.Api.Pricing;

public static class PriceCalculator
{
    // İlk fiyat akışında desteklenen birim ve satış tutarının yuvarlama adımı.
    public const string Unit = "TRY_PER_FINE_GRAM";
    private const decimal RoundingStep = 5m;

    // Pozitif ham kura makas oranını uygular. Geçersiz birim, pozitif olmayan sonuç veya sayısal taşmada null döner.
    public static decimal? Calculate(decimal rawAmount, string unit, decimal spread)
    {
        if (unit != Unit || rawAmount <= 0m)
        {
            return null;
        }

        try
        {
            var adjustedAmount = rawAmount * (1m + spread);
            if (adjustedAmount <= 0m)
            {
                return null;
            }

            // Tam katı koru. Ara değerleri bir sonraki 5 TL katına yükselt.
            var remainder = adjustedAmount % RoundingStep;
            return remainder == 0m ? adjustedAmount : adjustedAmount - remainder + RoundingStep;
        }
        catch (OverflowException)
        {
            return null;
        }
    }
}
