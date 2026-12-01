using System.Globalization;
using System.Text.Json;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal static class PricingOperator
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static async Task<int> RunAsync(string[] args, PostgresPriceStore? store, CancellationToken cancellationToken)
    {
        if (args is not [var command, var business, var branch, var first, var second] ||
            !Guid.TryParse(business, out var businessId) ||
            !long.TryParse(branch, CultureInfo.InvariantCulture, out var branchId) || branchId <= 0)
        {
            return Usage();
        }

        if (store is null)
        {
            return WriteResult(new("database_unconfigured"), 1);
        }

        try
        {
            PricingResult result;
            if (command == "rule" && long.TryParse(first, CultureInfo.InvariantCulture, out var expectedVersion) &&
                expectedVersion > 0 && TryDecimal(second, out var spread))
            {
                result = await store.ChangeRuleAsync(businessId, branchId, expectedVersion, spread, cancellationToken);
            }
            else if (command == "rate" && TryDecimal(first, out var amount) &&
                DateTimeOffset.TryParse(second, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var observedAt))
            {
                result = await store.PublishRateAsync(businessId, branchId, amount, observedAt, cancellationToken);
            }
            else
            {
                return Usage();
            }

            return WriteResult(result, result.Status switch
            {
                "updated" or "unchanged" or "published" => 0,
                "conflict" => 3,
                _ => 4
            });
        }
        catch (PostgresException error)
        {
            Console.Error.WriteLine($"PostgreSQL SQLSTATE {error.SqlState}");
            return WriteResult(new("database_error"), 1);
        }
        catch (NpgsqlException)
        {
            return WriteResult(new("database_error"), 1);
        }
        catch (OverflowException)
        {
            return WriteResult(new("numeric_overflow"), 1);
        }
    }

    private static bool TryDecimal(string text, out decimal value) =>
        decimal.TryParse(text, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint,
            CultureInfo.InvariantCulture, out value);

    private static int Usage()
    {
        Console.Error.WriteLine("pricing rule <business UUID> <branch id> <expected rule version> <spread>");
        Console.Error.WriteLine("pricing rate <business UUID> <branch id> <amount> <observed at ISO-8601>");
        return 2;
    }

    private static int WriteResult(PricingResult result, int exitCode)
    {
        Console.WriteLine(JsonSerializer.Serialize(result, Json));
        return exitCode;
    }
}
