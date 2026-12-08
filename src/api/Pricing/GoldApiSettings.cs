using System.Globalization;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal sealed record GoldApiSettings(string ApiKey, Guid BusinessId, long BranchId,
    TimeSpan PollInterval, int MaxRequestsPerRun, bool EnableAdditionalPairs)
{
    public static GoldApiSettings? Read(IConfigurationSection section)
    {
        var key = section["ApiKey"]?.Trim();
        if (string.IsNullOrEmpty(key) || key.Any(character => character is <= ' ' or > '~') ||
            !Guid.TryParse(section["BusinessId"], out var businessId) || businessId == Guid.Empty ||
            !long.TryParse(section["BranchId"], NumberStyles.None, CultureInfo.InvariantCulture, out var branchId) || branchId <= 0 ||
            !int.TryParse(section["PollIntervalSeconds"] ?? "45", NumberStyles.None, CultureInfo.InvariantCulture,
                out var seconds) || seconds is < 1 or > 86_400 ||
            !int.TryParse(section["MaxRequestsPerRun"] ?? "5", NumberStyles.None, CultureInfo.InvariantCulture,
                out var limit) ||
            !bool.TryParse(section["EnableAdditionalPairs"] ?? "true", out var additionalPairs))
        {
            return null;
        }

        return new(key, businessId, branchId, TimeSpan.FromSeconds(seconds), limit, additionalPairs);
    }
}
