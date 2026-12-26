using Microsoft.AspNetCore.SignalR;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal sealed record MarketStreamOptions(bool Enabled);

// Sadece kamu fiyatı. Her bağlantı en fazla bir mevcut şube adresine katılabilir.
internal sealed class MarketHub(NpgsqlDataSource source, MarketListener listener) : Hub
{
    public async Task<bool> Subscribe(string slug)
    {
        if (string.IsNullOrEmpty(slug) || slug.Length > 512 || Context.Items.ContainsKey("store"))
            throw new HubException("invalid_store");
        await using var command = source.CreateCommand("SELECT EXISTS (SELECT FROM pricing.branch WHERE slug = $1)");
        command.Parameters.AddWithValue(slug);
        if (await command.ExecuteScalarAsync(Context.ConnectionAborted) is not true)
            throw new HubException("invalid_store");

        Context.Items["store"] = slug;
        await Groups.AddToGroupAsync(Context.ConnectionId, slug, Context.ConnectionAborted);
        listener.Track(Context.ConnectionId, slug);
        return listener.Ready;
    }

    public override Task OnDisconnectedAsync(Exception? exception)
    {
        listener.Untrack(Context.ConnectionId);
        return base.OnDisconnectedAsync(exception);
    }
}

internal sealed partial class PostgresPriceStore
{
    // NOTIFY yalnız başarılı COMMIT sonrasında teslim edilir. CLI yazımları da aynı yolu kullanır.
    private async Task CommitMarketAsync(NpgsqlTransaction transaction, long branchId, CancellationToken cancel,
        bool changed = true)
    {
        if (stream.Enabled && changed)
            await DatabaseCommands.ExecuteAsync(transaction, cancel,
                "SELECT pg_notify('bilsoft_prices', slug) FROM pricing.branch WHERE id = $1 AND length(slug) <= 512", branchId);
        await transaction.CommitAsync(cancel);
    }
}

// API örnekleri aynı bildirimi alır, her biri kendi WebSocket grubuna v2 kamu görüntüsünü yollar.
internal sealed class MarketListener(NpgsqlDataSource source, IHubContext<MarketHub> hub, PostgresPriceStore prices,
    IConfiguration configuration, ILogger<MarketListener> log) : BackgroundService
{
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, string> stores = new();
    public void Track(string connection, string slug) => stores[connection] = slug;
    public void Untrack(string connection) => stores.TryRemove(connection, out _);

    // Dinleyiciden bağımsız olarak etkin şubeleri tek sorguda kontrol et.
    private async Task CheckVersionsAsync(NpgsqlDataSource source, CancellationToken stop)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(2));
        while (await timer.WaitForNextTickAsync(stop))
        {
            if (!ready || stores.IsEmpty) continue;
            try
            {
                await using var query = source.CreateCommand("""
                    SELECT slug, stream_version
                    FROM pricing.branch b WHERE slug = ANY($1)
                    """);
                query.Parameters.AddWithValue(stores.Values.Distinct().ToArray());
                var versions = new List<(string Slug, long Version)>();
                await using (var rows = await query.ExecuteReaderAsync(stop))
                {
                    while (await rows.ReadAsync(stop))
                        if (!rows.IsDBNull(1)) versions.Add((rows.GetString(0), rows.GetInt64(1)));
                }
                foreach (var row in versions)
                    if (ready) await hub.Clients.Group(row.Slug).SendAsync("MarketVersion", row.Version, stop);
            }
            catch (Exception error) when (!stop.IsCancellationRequested)
            {
                log.LogWarning("Market version check failed ({Type}, {Code}).", error.GetType().Name,
                    (error as PostgresException)?.SqlState);
            }
        }
    }

    private volatile bool ready;
    public bool Ready => ready;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await Task.WhenAll(ListenAsync(stoppingToken), CheckVersionsAsync(source, stoppingToken));
    }

    private async Task ListenAsync(CancellationToken stoppingToken)
    {
        // LISTEN uzun ömürlüdür. Tek bağlantılı test havuzunu bile işgal etmemeli.
        var settings = new NpgsqlConnectionStringBuilder(configuration.GetConnectionString("Pricing"))
            { Pooling = false, KeepAlive = 15, ApplicationName = "bilsoft-price-listener" };
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await using var db = new NpgsqlConnection(settings.ConnectionString);
                await db.OpenAsync(stoppingToken);
                var pending = new HashSet<string>(StringComparer.Ordinal);
                db.Notification += (_, e) =>
                {
                    if (e.Channel == "bilsoft_prices" && e.Payload.Length is > 0 and <= 512)
                        pending.Add(e.Payload);
                };
                await using var listen = new NpgsqlCommand("LISTEN bilsoft_prices", db);
                await listen.ExecuteNonQueryAsync(stoppingToken);
                ready = true;
                await hub.Clients.All.SendAsync("StreamState", true, stoppingToken);
                while (!stoppingToken.IsCancellationRequested)
                {
                    if (pending.Count == 0) await db.WaitAsync(stoppingToken);
                    // Aynı kaynak okumasından gelen altın, döviz ve ziynet yazılarını birleştir.
                    var until = Environment.TickCount64 + 60;
                    while (Environment.TickCount64 < until && pending.Count < 128)
                        await db.WaitAsync((int)Math.Max(1, until - Environment.TickCount64), stoppingToken);

                    foreach (var slug in pending)
                    {
                        var snapshot = await prices.ReadMarketAsync(slug, stoppingToken);
                        if (snapshot is not null)
                            await hub.Clients.Group(slug).SendAsync("Prices", snapshot, stoppingToken);
                    }
                    pending.Clear();
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception error) when (!stoppingToken.IsCancellationRequested)
            {
                log.LogWarning("Price stream unavailable ({Type}, {Code}, {Location}). Retrying.",
                    error.GetType().Name, (error as PostgresException)?.SqlState, error.TargetSite?.Name);
                if (ready)
                {
                    ready = false;
                    await hub.Clients.All.SendAsync("StreamState", false, stoppingToken);
                }
                await Task.Delay(TimeSpan.FromSeconds(3), stoppingToken);
            }
        }
    }
}
