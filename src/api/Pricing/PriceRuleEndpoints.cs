using System.Security.Claims;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal static class PriceRuleEndpoints
{
    public static void MapPriceRuleEndpoints(this WebApplication app)
    {
        var rule = app.MapGroup("/api/v1/admin/branches/{branchId:long}/price-rule").RequireAuthorization();
        rule.MapGet("", GetAsync);
        rule.MapPut("", PutAsync);
    }

    private static async Task<IResult> GetAsync(long branchId, ClaimsPrincipal user, HttpContext context)
    {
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

    private static async Task<IResult> PutAsync(
        long branchId, RuleChange request, ClaimsPrincipal user, HttpContext context)
    {
        var subject = user.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }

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

    private sealed record RuleChange(long? ExpectedVersion, decimal? Spread);
}
