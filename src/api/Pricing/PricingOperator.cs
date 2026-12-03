using System.Globalization;
using System.Text.Json;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal static class PricingOperator
{
    // CLI sonuç alanlarının adları web sözleşmesiyle aynı biçimde yazılır.
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    // rule ve rate komutlarını ayrıştırır, depoya iletir ve JSON sonucu ile süreç çıkış kodu üretir.
    public static async Task<int> RunAsync(string[] args, PostgresPriceStore? store, CancellationToken cancellationToken)
    {
        if (args is not [var command, var business, var branch, var first, var second] ||
            !Guid.TryParse(business, out var businessId) ||
            !long.TryParse(branch, CultureInfo.InvariantCulture, out var branchId) || branchId <= 0)
        {
            return Usage();
        }

        // Bağlantı yapılandırması eksikse komut veritabanına gitmeden hata döner.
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

            // 0 başarı, 3 sürüm çakışması, 4 iş kuralı reddidir. Kullanım ve altyapı hataları ayrı kodlarla döner.
            return WriteResult(result, result.Status switch
            {
                "updated" or "unchanged" or "published" => 0,
                "conflict" => 3,
                _ => 4
            });
        }
        // Veritabanı tanısı için standart SQLSTATE kodunu stderr'e yaz.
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

    // Operatör girdisinde işletim sistemi dilinden bağımsız olarak ondalık nokta ve isteğe bağlı işaret kabul edilir.
    private static bool TryDecimal(string text, out decimal value) =>
        decimal.TryParse(text, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint,
            CultureInfo.InvariantCulture, out value);

    // Kullanım biçimini stderr'e yazıp çıkış kodu 2 döndürür.
    private static int Usage()
    {
        Console.Error.WriteLine("pricing rule <business UUID> <branch id> <expected rule version> <spread>");
        Console.Error.WriteLine("pricing rate <business UUID> <branch id> <amount> <observed at ISO-8601>");
        return 2;
    }

    // JSON'u stdout'a yazar ve çağıranın seçtiği süreç çıkış kodunu döndürür.
    private static int WriteResult(PricingResult result, int exitCode)
    {
        Console.WriteLine(JsonSerializer.Serialize(result, Json));
        return exitCode;
    }
}
