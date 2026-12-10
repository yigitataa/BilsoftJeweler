using Bilsoft.Kuyumculuk.Api;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal static class PanelAuthenticationFixture
{
    public static async Task<int> RunAsync()
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Testing" });
        builder.WebHost.UseUrls(builder.Configuration["PanelFixture:ApiUrl"] ?? "http://127.0.0.1:0");
        var key = Convert.FromBase64String(builder.Configuration["PanelFixture:SigningKey"] ??
            throw new InvalidOperationException("Panel fixture key missing."));
        var issuer = builder.Configuration["PanelFixture:Issuer"] ??
            throw new InvalidOperationException("Panel fixture issuer missing.");
        if (builder.Configuration["PanelFixture:RetailClockFile"] is { } clockFile)
        {
            builder.Services.AddSingleton<TimeProvider>(new CashFixtureClock(clockFile));
        }

        // The test executable supplies a transient key while keeping the API's JWT handler and endpoints.
        builder.Services.PostConfigure<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme, options =>
        {
            options.Events = new JwtBearerEvents();
            options.TokenValidationParameters = new TokenValidationParameters
            {
                ValidIssuer = issuer,
                ValidAudience = "bilsoft-panel-fixture",
                ValidAlgorithms = [SecurityAlgorithms.HmacSha256],
                IssuerSigningKey = new SymmetricSecurityKey(key),
                ValidateIssuerSigningKey = true,
                ClockSkew = TimeSpan.Zero
            };
        });

        if (builder.Configuration["PanelFixture:MarketDirectory"] is { } directory)
        {
            MarketProviderFixture.Configure(builder, directory, manual: true);
        }

        await using var app = ApiApplication.Build(builder);
        await app.RunAsync();
        return 0;
    }
}
