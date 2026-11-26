namespace Bilsoft.Kuyumculuk.Api.Pricing;

public static class PriceCalculator
{
    public const string Unit = "TRY_PER_FINE_GRAM";
    private const decimal RoundingStep = 5m;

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

            var remainder = adjustedAmount % RoundingStep;
            return remainder == 0m ? adjustedAmount : adjustedAmount - remainder + RoundingStep;
        }
        catch (OverflowException)
        {
            return null;
        }
    }
}
