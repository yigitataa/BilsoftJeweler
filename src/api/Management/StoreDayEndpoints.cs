using System.Security.Claims;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Management;

internal static class StoreDayEndpoints
{
    public static void MapStoreDayEndpoints(this WebApplication app) =>
        app.MapGet("/api/v1/admin/branches/{branchId:long}/store-day", ReadAsync).RequireAuthorization();

    private static async Task<IResult> ReadAsync(long branchId, HttpContext context)
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = context.User.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }
        var store = context.RequestServices.GetService<StoreDayStore>();
        if (store is null)
        {
            return ApiApplication.NotReady();
        }

        try
        {
            return await store.ReadAsync(subject, branchId, context.RequestAborted) is { } result
                ? Results.Ok(result) : Results.NotFound();
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }
}
