using System.Security.Claims;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Pricing;

internal static class BranchEndpoints
{
    public static void MapBranchEndpoints(this WebApplication app) =>
        app.MapGet("/api/v1/admin/branches", ListAsync).RequireAuthorization();

    private static async Task<IResult> ListAsync(ClaimsPrincipal user, HttpContext context)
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
            return Results.Ok(await store.ListBranchesAsync(subject, context.RequestAborted));
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }
}
