using System.Globalization;
using System.Xml.Linq;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal static class TrxReport
{
    private static readonly XNamespace Ns = "http://microsoft.com/schemas/VisualStudio/TeamTest/2010";
    private const string ListId = "8c84fa94-04c1-424b-9868-57a2d4851a1d";
    private const string Storage = "Bilsoft.Kuyumculuk.PriceTests.dll";

    // Test sonuçlarını CI ve test görüntüleyicilerinin okuyabildiği TRX XML dosyasına yazar.
    public static void Write(string path, DateTimeOffset start, DateTimeOffset finish, List<TestResult> results)
    {
        var executions = new XElement(Ns + "Results");
        var definitions = new XElement(Ns + "TestDefinitions");
        var entries = new XElement(Ns + "TestEntries");
        // Her testin sonucu, tanımı ve liste girdisi aynı test ve yürütme kimliklerine bağlanır.
        foreach (var result in results)
        {
            var testId = Guid.NewGuid();
            var executionId = Guid.NewGuid();
            var error = result.Error;
            executions.Add(new XElement(Ns + "UnitTestResult",
                new XAttribute("testId", testId), new XAttribute("executionId", executionId),
                new XAttribute("testName", result.Case.Id), new XAttribute("testListId", ListId),
                new XAttribute("computerName", Environment.GetEnvironmentVariable("RUNNER_OS") ?? "local"),
                new XAttribute("startTime", Timestamp(result.Start)),
                new XAttribute("endTime", Timestamp(result.Start + result.Duration)),
                new XAttribute("duration", result.Duration.ToString("c", CultureInfo.InvariantCulture)),
                new XAttribute("outcome", error is null ? "Passed" : "Failed"),
                new XElement(Ns + "Output", error is null ? null : new XElement(Ns + "ErrorInfo",
                    new XElement(Ns + "Message", error.Message), new XElement(Ns + "StackTrace", error.StackTrace)))));
            definitions.Add(new XElement(Ns + "UnitTest", new XAttribute("id", testId),
                new XAttribute("name", result.Case.Id), new XAttribute("storage", Storage),
                new XElement(Ns + "Execution", new XAttribute("id", executionId)),
                new XElement(Ns + "TestMethod", new XAttribute("codeBase", Storage),
                    new XAttribute("className", result.Case.Run.Method.DeclaringType?.FullName ?? nameof(PriceTestRunner)),
                    new XAttribute("name", result.Case.Id))));
            entries.Add(new XElement(Ns + "TestEntry", new XAttribute("testId", testId),
                new XAttribute("executionId", executionId), new XAttribute("testListId", ListId)));
        }

        // Koşu özeti toplam, başarılı ve başarısız örnek sayılarını içerir.
        var failed = results.Count(result => result.Error is not null);
        var document = new XDocument(new XElement(Ns + "TestRun", new XAttribute("id", Guid.NewGuid()),
            new XAttribute("name", "Bilsoft.Kuyumculuk.PriceTests"),
            new XElement(Ns + "Times", new XAttribute("creation", Timestamp(start)),
                new XAttribute("queuing", Timestamp(start)), new XAttribute("start", Timestamp(start)),
                new XAttribute("finish", Timestamp(finish))),
            executions, definitions, entries,
            new XElement(Ns + "TestLists", new XElement(Ns + "TestList",
                new XAttribute("name", "Results Not in a List"), new XAttribute("id", ListId))),
            new XElement(Ns + "ResultSummary", new XAttribute("outcome", failed == 0 ? "Completed" : "Failed"),
                new XElement(Ns + "Counters", new XAttribute("total", results.Count),
                    new XAttribute("executed", results.Count), new XAttribute("passed", results.Count - failed),
                    new XAttribute("failed", failed)))));
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        document.Save(path);
    }

    // Zaman bilgisini kültürden bağımsız ISO biçiminde kaydeder.
    private static string Timestamp(DateTimeOffset timestamp) => timestamp.ToString("o", CultureInfo.InvariantCulture);
}
