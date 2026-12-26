using System.Diagnostics;
using System.Globalization;
using System.Text.Json;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal static class PriceTestRunner
{
    // Test hostu ve havuz denetimi için özel modları, normal çalışmada test seçimini ve TRX çıktısını yönetir.
    public static async Task<int> Main(string[] args)
    {
        if (args is ["price-benchmark", var transport])
        {
            return await PriceBenchmark.RunAsync(transport);
        }

        if (args is ["auth-host"])
        {
            return await PriceAuthorizationTests.RunHostAsync();
        }

        if (args is ["auth-rls"])
        {
            await PriceAuthorizationTests.CheckPoolAsync();
            return 0;
        }

        if (args is ["panel-auth-host"])
        {
            return await PanelAuthenticationFixture.RunAsync();
        }

        if (args is ["cash-commerce-fixture"])
        {
            await CashCommerceFixture.RunAsync();
            return 0;
        }

        if (args is ["gold-api-host", var scenario, var directory])
        {
            return await GoldApiFixture.RunHostAsync(scenario, directory);
        }

        // Sayı biçimi regresyonlarını yakalamak için testleri Türkçe süreç kültürüyle çalıştır.
        CultureInfo.DefaultThreadCurrentCulture = CultureInfo.GetCultureInfo("tr-TR");
        string? report = null;
        if (args is ["--trx", var path, .. var filters])
        {
            report = path;
            args = filters;
        }

        // Tüm testler, bir grup veya açık test kimlikleri seçilebilir. Kontrollü CI hatası ayrı bir kimlikle çalışır.
        TestCase[] cases = [.. PriceUnitTests.Cases, .. PriceApiTests.Cases];
        var selected = args switch
        {
            [] => cases,
            ["--unit"] => PriceUnitTests.Cases,
            ["--api"] => PriceApiTests.Cases,
            ["S-03[dotnet-failure]"] => [new(args[0], "Raporlanan kontrollü doğrulama hatası", () =>
            {
                Equal("expected", "intentional failure", "CI failure probe");
                return Task.CompletedTask;
            })],
            _ when args.All(id => cases.Any(test => test.Id == id)) =>
                cases.Where(test => args.Contains(test.Id)).ToArray(),
            _ => [],
        };
        if (selected.Length == 0)
        {
            Console.Error.WriteLine("Bilinmeyen test kimliği.");
            return 2;
        }

        var started = DateTimeOffset.UtcNow;
        var results = new List<TestResult>();
        // Her örnek kendi süre ve hata kaydına sahiptir. Bir assertion hatası sonraki örneklerin çalışmasını kesmez.
        foreach (var test in selected)
        {
            var testStart = DateTimeOffset.UtcNow;
            var timer = Stopwatch.StartNew();
            Exception? failure = null;
            Console.WriteLine($"{test.Id} — {test.Expected}");
            try
            {
                await test.Run();
                Console.WriteLine($"{test.Id} Geçti ({timer.Elapsed.TotalMilliseconds:F2} ms)");
            }
            catch (Exception error)
            {
                failure = error;
                Console.Error.WriteLine($"{test.Id} Kaldı ({timer.Elapsed.TotalMilliseconds:F2} ms)\n{error}");
            }
            results.Add(new TestResult(test, testStart, timer.Elapsed, failure));
        }

        // İstendiğinde başarılı ve başarısız örneklerin tamamını tek TRX raporuna yaz.
        if (report is not null)
        {
            try
            {
                TrxReport.Write(report, started, DateTimeOffset.UtcNow, results);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException)
            {
                Console.Error.WriteLine($"TRX yazılamadı: {error.Message}");
                return 2;
            }
        }

        return results.Any(result => result.Error is not null) ? 1 : 0;
    }

    // Beklenen ve gözleneni karşılaştırır. Eşitlik yoksa senaryoyu başarısız yapan istisna üretir.
    public static void Equal<T>(T expected, T actual, string field)
    {
        var observed = JsonSerializer.Serialize(actual);
        if (!EqualityComparer<T>.Default.Equals(expected, actual))
        {
            throw new InvalidOperationException($"{field} beklenen {JsonSerializer.Serialize(expected)}, gözlenen {observed}.");
        }

        Console.WriteLine($"{field} = {observed}");
    }
}

// Test tanımı katalog kimliğini, beklentiyi ve çalıştırılacak senaryoyu taşır.
internal sealed record TestCase(string Id, string Expected, Func<Task> Run);
// Tek örneğin başlangıç zamanını, süresini ve varsa assertion hatasını taşır.
internal sealed record TestResult(TestCase Case, DateTimeOffset Start, TimeSpan Duration, Exception? Error);

// Güncellik eşiği testlerinin duvar saatini beklemeden belirli anlara ilerlemesini sağlar.
internal sealed class TestClock : TimeProvider
{
    public static readonly DateTimeOffset Start = new(2026, 11, 26, 9, 0, 0, TimeSpan.Zero);
    public DateTimeOffset Now { get; set; } = Start;

    public override DateTimeOffset GetUtcNow() => Now;
}
