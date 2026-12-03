using System.Security.Claims;
using System.Text.Encodings.Web;
using Bilsoft.Kuyumculuk.Api;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;
using static Bilsoft.Kuyumculuk.PriceTests.PriceTestRunner;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal static class PriceAuthorizationTests
{
    // Yetki entegrasyonları için gerçek API kurulumu üzerinde test derlemesine özel sentetik oturum hostunu başlatır.
    public static async Task<int> RunHostAsync()
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Testing" });
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        if (builder.Configuration["CashFixture:ClockFile"] is { Length: > 0 } clockFile)
        {
            builder.Services.AddSingleton<TimeProvider>(new CashFixtureClock(clockFile));
        }
        builder.Services.AddAuthentication().AddScheme<AuthenticationSchemeOptions, FixtureAuthentication>(
            FixtureAuthentication.SchemeName, _ => { });
        builder.Services.PostConfigure<AuthenticationOptions>(options =>
            options.DefaultScheme = FixtureAuthentication.SchemeName);
        await using var app = ApiApplication.Build(builder);
        await app.RunAsync();
        return 0;
    }

    // Aynı fiziksel Npgsql bağlantısını commit ve rollback sonrasında kullanıp işlem kapsamının temizlendiğini sınar.
    public static async Task CheckPoolAsync()
    {
        var settings = new NpgsqlConnectionStringBuilder(new ConfigurationBuilder().AddEnvironmentVariables()
            .Build().GetConnectionString("Pricing"))
        {
            // Tek fiziksel bağlantı ve kapatılan otomatik sıfırlama, kapsam temizliğinin doğrudan PostgreSQL işlemine ait olduğunu gösterir.
            MaxPoolSize = 1,
            NoResetOnClose = true
        };
        await using var pool = NpgsqlDataSource.Create(settings.ConnectionString);
        int originalPid;
        await using (var connection = await pool.OpenConnectionAsync())
        {
            originalPid = (int)(await ScalarAsync(connection, "SELECT pg_backend_pid()"))!;
            Equal("bilsoft_app", (string?)await ScalarAsync(connection, "SELECT current_user"), "Oturum rolü");
            await CheckUnscopedAsync(connection);

            await using var transaction = await connection.BeginTransactionAsync();
            await ScalarAsync(connection, "SELECT set_config('pricing.auth_subject', 'fixture-a', true)");
            await ScalarAsync(connection, "SELECT set_config('pricing.branch_id', '1', true)");
            Equal("1", (string?)await ScalarAsync(connection,
                "SELECT string_agg(branch_id::text, ',') FROM pricing.branch_membership"), "A üyelik kapsamı");
            Equal("1|1|1", await PrivateCountsAsync(connection), "A kural, snapshot, yayın erişimi");
            Equal(0L, (long?)await ScalarAsync(connection, "SELECT count(*) FROM pricing.price_rule WHERE branch_id=2"),
                "A kapsamından B kuralı");
            await ScalarAsync(connection, "SELECT set_config('pricing.branch_id', '2', true)");
            Equal("0|0|0", await PrivateCountsAsync(connection), "A kimliğiyle B kapsamı");
            await transaction.CommitAsync();
        }

        await using (var connection = await pool.OpenConnectionAsync())
        {
            Equal(originalPid, (int?)await ScalarAsync(connection, "SELECT pg_backend_pid()"), "Commit sonrası aynı PID");
            await CheckUnscopedAsync(connection);
            await using var transaction = await connection.BeginTransactionAsync();
            await ScalarAsync(connection, "SELECT set_config('pricing.auth_subject', 'fixture-b', true)");
            await ScalarAsync(connection, "SELECT set_config('pricing.branch_id', '2', true)");
            Equal("2", (string?)await ScalarAsync(connection,
                "SELECT string_agg(branch_id::text, ',') FROM pricing.price_rule"), "B kapsamı");
            await transaction.RollbackAsync();
        }

        await using (var connection = await pool.OpenConnectionAsync())
        {
            Equal(originalPid, (int?)await ScalarAsync(connection, "SELECT pg_backend_pid()"), "Rollback sonrası aynı PID");
            await CheckUnscopedAsync(connection);
        }
    }

    // İşlem kapsamı boşken üyelik ve fiyat satırlarının uygulama rolüne görünmediğini doğrular.
    private static async Task CheckUnscopedAsync(NpgsqlConnection connection)
    {
        Equal(true, (bool?)await ScalarAsync(connection, """
            SELECT NULLIF(current_setting('pricing.branch_id', true), '') IS NULL
               AND NULLIF(current_setting('pricing.auth_subject', true), '') IS NULL
            """), "Bağlam boş");
        Equal("0|0|0", await PrivateCountsAsync(connection), "Bağlamsız kural, snapshot, yayın erişimi");
        Equal(0L, (long?)await ScalarAsync(connection, "SELECT count(*) FROM pricing.branch_membership"),
            "Bağlamsız üyelik erişimi");
    }

    // Kural, snapshot ve yayın için o anda görülen satır sayılarını döndürür.
    private static async Task<string?> PrivateCountsAsync(NpgsqlConnection connection) =>
        (string?)await ScalarAsync(connection, """
            SELECT concat_ws('|', (SELECT count(*) FROM pricing.price_rule),
                (SELECT count(*) FROM pricing.rate_snapshot), (SELECT count(*) FROM pricing.current_publication))
            """);

    // Aynı açık bağlantıda tek değerlik denetim sorgusu çalıştırır.
    private static async Task<object?> ScalarAsync(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        return await command.ExecuteScalarAsync();
    }

    // Yalnız test projesinde kayıt edilen kimlik doğrulama işleyicisi.
    private sealed class FixtureAuthentication(IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger, UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        public const string SchemeName = "PriceFixture";

        // Test başlığında tanınan sentetik kimlik için sub oluşturur. Diğer değerlerde oturum üretmez.
        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            var subject = Request.Headers["X-Test-Subject"].ToString();
            if (subject is not ("fixture-a" or "fixture-a-viewer" or "fixture-b" or "fixture-cashier"))
            {
                return Task.FromResult(AuthenticateResult.NoResult());
            }

            var identity = new ClaimsIdentity([new Claim("sub", subject)], Scheme.Name);
            return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name)));
        }
    }
}
