using System.Globalization;
using System.Text.RegularExpressions;

namespace Bilsoft.Kuyumculuk.Api.Cash;

internal static partial class CashAmounts
{
    public static bool TryRead(string? text, bool allowZero, out decimal amount) =>
        TryRead(text, 12, allowZero, out amount);

    public static bool TryReadCount(string? text, out decimal amount) =>
        TryRead(text, 20, allowZero: true, out amount);

    public static bool IsMovementAmount(decimal amount) =>
        amount is > 0 and <= 999999999999.99m && decimal.Round(amount, 2) == amount;

    public static string Format(decimal amount) => amount.ToString("F2", CultureInfo.InvariantCulture);

    private static bool TryRead(string? text, int integerDigits, bool allowZero, out decimal amount)
    {
        amount = 0;
        if (text is null || text.Length > integerDigits + 3 || !Money().IsMatch(text))
        {
            return false;
        }

        var dot = text.IndexOf('.');
        return (dot < 0 ? text.Length : dot) <= integerDigits &&
            decimal.TryParse(text, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out amount) &&
            (allowZero || amount > 0);
    }

    [GeneratedRegex(@"\A[0-9]+(?:\.[0-9]{1,2})?\z")]
    private static partial Regex Money();
}

internal sealed class CashClock(TimeProvider timeProvider)
{
    private static readonly TimeZoneInfo Istanbul = TimeZoneInfo.FindSystemTimeZoneById("Europe/Istanbul");

    public DateTimeOffset UtcNow()
    {
        var now = timeProvider.GetUtcNow();
        // PostgreSQL timestamps have microsecond precision. Keep first responses and replays identical.
        return now.AddTicks(-(now.Ticks % 10));
    }

    public static DateOnly BusinessDate(DateTimeOffset time) =>
        DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(time, Istanbul).DateTime);
}
