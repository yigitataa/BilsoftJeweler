using System.Diagnostics;
using System.Globalization;
using System.Text.Json;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal static class PriceTestRunner
{
    public static async Task<int> Main(string[] args)
    {
        if (args is ["auth-host"])
        {
            return await PriceAuthorizationTests.RunHostAsync();
        }

        if (args is ["auth-rls"])
        {
            await PriceAuthorizationTests.CheckPoolAsync();
            return 0;
        }

        CultureInfo.DefaultThreadCurrentCulture = CultureInfo.GetCultureInfo("tr-TR");
        TestCase[] cases = [.. PriceUnitTests.Cases, .. PriceApiTests.Cases];
        var selected = args.Length == 0 ? cases : cases.Where(test => args.Contains(test.Id)).ToArray();
        if (args.Any(id => !selected.Any(test => test.Id == id)))
        {
            Console.Error.WriteLine("Bilinmeyen test kimliği.");
            return 2;
        }

        var failed = 0;
        foreach (var test in selected)
        {
            var timer = Stopwatch.StartNew();
            Console.WriteLine($"{test.Id} — {test.Expected}");
            try
            {
                await test.Run();
                Console.WriteLine($"{test.Id} Geçti ({timer.Elapsed.TotalMilliseconds:F2} ms)");
            }
            catch (Exception error)
            {
                failed++;
                Console.Error.WriteLine($"{test.Id} Kaldı ({timer.Elapsed.TotalMilliseconds:F2} ms)\n{error}");
            }
        }

        return failed == 0 ? 0 : 1;
    }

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

internal sealed record TestCase(string Id, string Expected, Func<Task> Run);

internal sealed class TestClock : TimeProvider
{
    public static readonly DateTimeOffset Start = new(2026, 11, 26, 9, 0, 0, TimeSpan.Zero);
    public DateTimeOffset Now { get; set; } = Start;

    public override DateTimeOffset GetUtcNow() => Now;
}
