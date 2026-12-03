using System.Security.Claims;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal static class PriceRuleEndpoints
{
    // Aynı yönetim yoluna kimlik doğrulaması gerektiren GET ve PUT işlemlerini bağlar.
    public static void MapPriceRuleEndpoints(this WebApplication app)
    {
        var rule = app.MapGroup("/api/v1/admin/branches/{branchId:long}/price-rule").RequireAuthorization();
        rule.MapGet("", GetAsync);
        rule.MapPut("", PutAsync);
    }

    // Doğrulanmış sub ve şube kimliğiyle kuralı okur. Kullanılabilir kural bulunamazsa 404 döner.
    private static async Task<IResult> GetAsync(long branchId, ClaimsPrincipal user, HttpContext context)
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = user.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }

        var store = context.RequestServices.GetService<PostgresPriceStore>();
        if (store is null)
        {
            return ApiApplication.NotReady();
        }

        try
        {
            var result = await store.GetRuleAsync(subject, branchId, context.RequestAborted);
            return result is null ? Results.NotFound() : Results.Ok(result);
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    // Doğrulanmış sub ile beklenen sürümü ve yeni makası depoya iletir.
    private static async Task<IResult> PutAsync(
        long branchId, RuleChange request, ClaimsPrincipal user, HttpContext context)
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = user.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }

        // İstek gövdesinde pozitif kural sürümü ve açıkça gönderilmiş bir makas değeri gerekir.
        if (request.ExpectedVersion is not > 0 || request.Spread is not { } spread)
        {
            return Results.BadRequest(new { status = "invalid_request" });
        }

        var store = context.RequestServices.GetService<PostgresPriceStore>();
        if (store is null)
        {
            return ApiApplication.NotReady();
        }

        try
        {
            var result = await store.ChangeRuleAsync(subject, branchId, request.ExpectedVersion.Value, spread,
                context.RequestAborted);
            // Depo sonucunu HTTP durumuna çevirir. Sürüm çakışması 409, iş kuralı reddi 422 olur.
            return result.Status switch
            {
                "updated" or "unchanged" => Results.Ok(result),
                "not_found" or "rule_missing" => Results.NotFound(),
                "conflict" => Results.Conflict(result),
                "no_fresh_rate" or "invalid_price" => Results.UnprocessableEntity(result),
                _ => Results.StatusCode(StatusCodes.Status500InternalServerError)
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
        catch (OverflowException)
        {
            return Results.Problem(statusCode: StatusCodes.Status500InternalServerError);
        }
    }

    // Alanlar nullable olduğu için eksik makas ile açıkça gönderilen 0 birbirinden ayırt edilir.
    private sealed record RuleChange(long? ExpectedVersion, decimal? Spread);
}
