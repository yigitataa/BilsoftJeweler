using System.Globalization;

namespace Bilsoft.Kuyumculuk.Api.Management;

internal sealed record ReportRequest(string Kind, string Period, DateOnly From, DateOnly To, string? Party)
{
    internal static ReportRequest? Parse(string kind, string? period, string? from, string? to, string? party, DateOnly today)
    {
        if (kind is not ("sales" or "purchases" or "stock" or "cash" or "accounts") ||
            (!string.IsNullOrEmpty(party) && (kind != "accounts" || party is not ("customer" or "supplier"))))
        {
            return null;
        }

        period = string.IsNullOrEmpty(period) ? "daily" : period;
        if (!DateOnly.TryParseExact(from, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var anchor))
        {
            if (!string.IsNullOrEmpty(from) || period == "custom") return null;
            anchor = today;
        }
        if (period == "custom")
        {
            return DateOnly.TryParseExact(to, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var end)
                && end >= anchor ? new(kind, period, anchor, end, party) : null;
        }
        if (!string.IsNullOrEmpty(to)) return null;

        return period switch
        {
            "daily" => new(kind, period, anchor, anchor, party),
            "monthly" => new(kind, period, new(anchor.Year, anchor.Month, 1),
                new(anchor.Year, anchor.Month, DateTime.DaysInMonth(anchor.Year, anchor.Month)), party),
            "yearly" => new(kind, period, new(anchor.Year, 1, 1), new(anchor.Year, 12, 31), party),
            _ => null
        };
    }
}
