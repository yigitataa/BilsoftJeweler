using Bilsoft.Kuyumculuk.Api.Pricing;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api;

public static class ApiApplication
{
    public static WebApplication Build(WebApplicationBuilder builder)
    {
        builder.Services.TryAddSingleton(TimeProvider.System);
        var authority = builder.Configuration["Authentication:Authority"];
        var audience = builder.Configuration["Authentication:Audience"];
        builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(options =>
        {
            options.MapInboundClaims = false;
            options.IncludeErrorDetails = false;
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
        });
        builder.Services.AddAuthorization();

        var connectionString = builder.Configuration.GetConnectionString("Pricing");
        var database = ApplicationDatabaseSettings(connectionString);
        if (database is not null)
        {
            builder.Services.AddSingleton(_ => NpgsqlDataSource.Create(database.ConnectionString));
            builder.Services.AddSingleton<PostgresPriceStore>();
        }

        var demo = builder.Configuration.GetSection("DemoPrices");
        var useTestStore = builder.Environment.IsEnvironment("Testing") && demo.GetValue("Enabled", false);
        if (useTestStore)
        {
            builder.Services.AddSingleton(services => new DemoPriceStore(
                services.GetRequiredService<TimeProvider>(), demo.GetValue("Spread", 0.01m)));
            builder.Services.AddSingleton<DemoRateProvider>();
        }

        var app = builder.Build();
        if (!string.IsNullOrWhiteSpace(connectionString) && database is null)
        {
            app.Logger.LogWarning("Pricing database settings must use the application role.");
        }

        app.MapGet("/health/live", () => Results.Ok(new { status = "ok" }));
        app.MapGet("/health/ready", (Delegate)CheckReadinessAsync);
        app.MapPriceRuleEndpoints();

        if (useTestStore)
        {
            app.MapGet("/api/v1/public/stores/{slug}/prices", (string slug, DemoPriceStore store) =>
                slug == DemoPriceStore.Slug ? Results.Ok(store.Read()) : Results.NotFound());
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

    internal static IResult NotReady() => Results.Json(new { status = "not_ready" },
        statusCode: StatusCodes.Status503ServiceUnavailable);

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
