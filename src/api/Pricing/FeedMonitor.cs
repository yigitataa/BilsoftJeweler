using System.Collections.Concurrent;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

// Tek Truncgil çalışanının son geçerli yanıtı, yayın sürümünden bağımsızdır.
internal sealed class FeedMonitor
{
    private sealed record Response(DateTimeOffset Observed, DateTimeOffset Received, TimeSpan Interval);
    private readonly ConcurrentDictionary<(long, string), Response> responses = new();

    public void Record(long branch, string symbol, DateTimeOffset observed, DateTimeOffset received, TimeSpan interval)
    {
        if (observed <= received)
            responses[(branch, symbol)] = new(observed, received, interval);
    }

    public string Status(long branch, string symbol, DateTimeOffset? published, DateTimeOffset now)
    {
        if (!responses.TryGetValue((branch, symbol), out var response) ||
            now < response.Received || now - response.Received > response.Interval + TimeSpan.FromSeconds(15))
            return "CHECKING";

        if (published >= response.Observed) return "WAITING";
        if (now - response.Observed >= PricePresentation.Freshness) return "CHECKING";
        return now - response.Received >= TimeSpan.FromSeconds(5) ? "STALE" : "CHECKING";
    }
}
