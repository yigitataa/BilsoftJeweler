using Bilsoft.Kuyumculuk.Api;
using Bilsoft.Kuyumculuk.Api.Pricing;

var isOperatorCommand = args is ["pricing", ..];
var builder = WebApplication.CreateBuilder(isOperatorCommand ? [] : args);
await using var app = ApiApplication.Build(builder);
if (isOperatorCommand)
{
    return await PricingOperator.RunAsync(args[1..], app.Services.GetService<PostgresPriceStore>(),
        app.Lifetime.ApplicationStopping);
}

await app.RunAsync();
return 0;
