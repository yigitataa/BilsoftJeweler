using Bilsoft.Kuyumculuk.Api;
using Bilsoft.Kuyumculuk.Api.Pricing;

// pricing öneki varsa aynı uygulama ayarlarıyla operatör moduna girilir. Bu mod HTTP sunucusunu başlatmaz.
var isOperatorCommand = args is ["pricing", ..];
var builder = WebApplication.CreateBuilder(isOperatorCommand ? [] : args);
await using var app = ApiApplication.Build(builder);
if (isOperatorCommand)
{
    return await PricingOperator.RunAsync(args[1..], app.Services.GetService<PostgresPriceStore>(),
        app.Lifetime.ApplicationStopping);
}

// Normal çalıştırmada Kestrel istekleri karşılar ve uygulama kapanana kadar bekler.
await app.RunAsync();
return 0;
