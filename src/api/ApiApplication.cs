using Bilsoft.Kuyumculuk.Api.Payments;
using Bilsoft.Kuyumculuk.Api.Access;
using Bilsoft.Kuyumculuk.Api.Accounts;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Gold;
using Bilsoft.Kuyumculuk.Api.Workshop;
using Bilsoft.Kuyumculuk.Api.StockOperations;
using Bilsoft.Kuyumculuk.Api.Documents;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Bilsoft.Kuyumculuk.Api.Management;
using Bilsoft.Kuyumculuk.Api.Pricing;
using Bilsoft.Kuyumculuk.Api.Sales;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api;

public static class ApiApplication
{
    // Yapılandırmadan bağımlılıkları ve HTTP yollarını kurar. Testler aynı kurulumdan kendi saatlerini kullanabilir.
    public static WebApplication Build(WebApplicationBuilder builder)
    {
        builder.Services.TryAddSingleton(TimeProvider.System);
        var authority = builder.Configuration["Authentication:Authority"];
        var audience = builder.Configuration["Authentication:Audience"];
        builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(options =>
        {
            // JWT içindeki sub adını koru ve belirteç doğrulama ayrıntılarını HTTP yanıtına yazma.
            options.MapInboundClaims = false;
            options.IncludeErrorDetails = false;
            // Kimlik sağlayıcısı ve hedef kitle birlikte tanımlanınca yönetim oturumu etkinleşir.
            if (string.IsNullOrWhiteSpace(authority) || string.IsNullOrWhiteSpace(audience))
            {
                options.Events = new JwtBearerEvents
                {
                    OnMessageReceived = context =>
                    {
                        context.NoResult();
                        return Task.CompletedTask;
                    }
                };
                return;
            }

            options.Authority = authority;
            options.Audience = audience;
            options.TokenValidationParameters.ValidateIssuerSigningKey = true;
            options.TokenValidationParameters.ClockSkew = TimeSpan.Zero;
        });
        builder.Services.AddAuthorization();

        var connectionString = builder.Configuration.GetConnectionString("Pricing");
        // Bağlantı ayarı doğrulanırsa uygulama rolü için ortak bir Npgsql bağlantı havuzu oluşturulur.
        var database = ApplicationDatabaseSettings(connectionString);
        var stream = new MarketStreamOptions(database is not null && builder.Configuration.GetValue("PriceStream:Enabled", true));
        if (database is not null)
        {
            builder.Services.AddSingleton(_ => NpgsqlDataSource.Create(database.ConnectionString));
            builder.Services.AddSingleton(new JewelleryPriceRules(builder.Configuration));
            builder.Services.AddSingleton(stream);
            builder.Services.AddSingleton<PostgresPriceStore>();
            builder.Services.AddSingleton<AccessStore>();
            builder.Services.AddSingleton<InventoryStore>();
            builder.Services.AddSingleton<CashClock>();
            builder.Services.AddSingleton<CashStore>();
            builder.Services.AddSingleton<StoreDayStore>();
            builder.Services.AddSingleton<SaleStore>();
            builder.Services.AddSingleton<PaymentStore>();
            builder.Services.AddSingleton<AccountStore>();
            builder.Services.AddSingleton<PurchaseDocumentStore>();
            var synthetic = builder.Environment.IsEnvironment("Testing") &&
                builder.Configuration.GetValue<bool>("Documents:SyntheticEnabled");
            builder.Services.AddSingleton(new DocumentProviderOptions(synthetic
                ? new SyntheticDocumentProvider(builder.Configuration["Documents:SyntheticScenario"]) : null));
            builder.Services.AddSingleton<DocumentStore>();
            builder.Services.AddSingleton<GoldStore>();
            builder.Services.AddSingleton<WorkshopStore>();
            builder.Services.AddSingleton<StockOperationsStore>();
        }

        var demo = builder.Configuration.GetSection("DemoPrices");
        // Bellek içi fiyat deposu yalnızca Testing ortamında açıkça etkinleştirildiğinde seçilir.
        var useTestStore = builder.Environment.IsEnvironment("Testing") && demo.GetValue("Enabled", false);
        if (useTestStore)
        {
            builder.Services.AddSingleton(services => new DemoPriceStore(
                services.GetRequiredService<TimeProvider>(), demo.GetValue("Spread", 0.01m)));
            builder.Services.AddSingleton<DemoRateProvider>();
        }

        if (stream.Enabled && !useTestStore)
        {
            builder.Services.AddSignalR(options => options.MaximumReceiveMessageSize = 4096);
            builder.Services.AddSingleton<MarketListener>();
            builder.Services.AddHostedService(services => services.GetRequiredService<MarketListener>());
        }

        var goldApi = builder.Configuration.GetSection("GoldApi");
        var goldApiRequested = !useTestStore && !string.IsNullOrWhiteSpace(goldApi["BusinessId"]);
        var goldApiSettings = goldApiRequested && database is not null ? GoldApiSettings.Read(goldApi) : null;
        if (goldApiSettings is not null)
        {
            builder.Services.AddSingleton(goldApiSettings);
            builder.Services.AddHttpClient(GoldApiFeed.ClientName, client =>
                {
                    client.Timeout = TimeSpan.FromSeconds(10);
                    client.MaxResponseContentBufferSize = 64 * 1024;
                })
                .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false })
                .RemoveAllLoggers();
            builder.Services.AddHostedService<GoldApiFeed>();
        }

        var app = builder.Build();
        if (!string.IsNullOrWhiteSpace(connectionString) && database is null)
        {
            app.Logger.LogWarning("Pricing database settings must use the application role.");
        }

        if (goldApiRequested && goldApiSettings is null)
        {
            app.Logger.LogWarning("Truncgil feed is inactive. Check the pricing database and GoldApi settings.");
        }

        // Canlılık süreçle, hazırlık fiyat veritabanına erişim ve izinlerle ilgilidir.
        app.MapGet("/health/live", () => Results.Ok(new { status = "ok" }));
        app.MapGet("/health/ready", (Delegate)CheckReadinessAsync);
        if (stream.Enabled && !useTestStore)
        {
            app.MapHub<MarketHub>("/hubs/prices", options =>
                options.Transports = Microsoft.AspNetCore.Http.Connections.HttpTransportType.WebSockets);
        }
        app.MapBranchEndpoints();
        app.MapAccessEndpoints();
        app.MapPriceRuleEndpoints();
        app.MapMarketEndpoints(useTestStore);
        app.MapInventoryEndpoints();
        app.MapCashEndpoints();
        app.MapStoreDayEndpoints();
        app.MapSaleEndpoints();
        app.MapPaymentEndpoints();
        app.MapAccountEndpoints();
        app.MapPurchaseDocumentEndpoints();
        app.MapDocumentEndpoints();
        app.MapGoldEndpoints();
        app.MapWorkshopEndpoints();
        app.MapStockOperationsEndpoints();

        if (useTestStore)
        {
            app.MapGet("/api/v1/public/stores/{slug}/prices", (string slug, DemoPriceStore store) =>
                slug == DemoPriceStore.Slug ? Results.Ok(store.Read()) : Results.NotFound());
            // Testler hazır bir kurla başlayabilir veya ilk yayını kendileri teslim edebilir.
            if (demo.GetValue("SeedEnabled", true))
            {
                var clock = app.Services.GetRequiredService<TimeProvider>();
                app.Services.GetRequiredService<DemoRateProvider>()
                    .Deliver(demo.GetValue("Amount", 5000m), clock.GetUtcNow());
            }
        }
        else
        {
            app.MapGet("/api/v1/public/stores/{slug}/prices", GetPricesAsync);
        }

        return app;
    }

    // Geçerli bir Host ve bilsoft_app kullanıcı adı içeren ayarı kabul eder. Hatalı veya eksik ayarda null döner.
    private static NpgsqlConnectionStringBuilder? ApplicationDatabaseSettings(string? connectionString)
    {
        if (string.IsNullOrWhiteSpace(connectionString))
        {
            return null;
        }

        try
        {
            var settings = new NpgsqlConnectionStringBuilder(connectionString);
            return settings.Username == "bilsoft_app" && !string.IsNullOrWhiteSpace(settings.Host)
                ? settings
                : null;
        }
        catch (ArgumentException)
        {
            return null;
        }
    }

    // Veritabanı denetimine iki saniye tanır. İstemci bağlantıyı kapatırsa isteğin iptali de denetime iletilir.
    private static async Task<IResult> CheckReadinessAsync(HttpContext context)
    {
        var store = context.RequestServices.GetService<PostgresPriceStore>();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted);
        timeout.CancelAfter(TimeSpan.FromSeconds(2));
        try
        {
            if (store is not null && await store.IsReadyAsync(timeout.Token))
            {
                return Results.Ok(new { status = "ready" });
            }
        }
        catch (NpgsqlException)
        {
            return NotReady();
        }
        catch (OperationCanceledException) when (!context.RequestAborted.IsCancellationRequested)
        {
            return NotReady();
        }

        return NotReady();
    }

    // Hazırlık ve fiyat uçlarının ortak 503 yanıtı.
    internal static IResult NotReady() => Results.Json(new { status = "not_ready" },
        statusCode: StatusCodes.Status503ServiceUnavailable);

    // Slug bulunamazsa 404, veritabanı erişilemezse 503, bilinen şube için fiyat yanıtı döner.
    private static async Task<IResult> GetPricesAsync(string slug, HttpContext context)
    {
        var store = context.RequestServices.GetService<PostgresPriceStore>();
        if (store is null)
        {
            return NotReady();
        }

        try
        {
            var response = await store.ReadAsync(slug, context.RequestAborted);
            return response is null ? Results.NotFound() : Results.Ok(response);
        }
        catch (NpgsqlException)
        {
            return NotReady();
        }
    }
}
