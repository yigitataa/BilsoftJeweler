using System.Security.Claims;
using System.Text.Json;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Access;

internal static class AccessEndpoints
{
    public static void MapAccessEndpoints(this WebApplication app)
    {
        var access = app.MapGroup("/api/v1/admin/access").RequireAuthorization();
        access.MapGet("/scopes", (Delegate)Scopes);
        access.MapGet("/businesses/{business:guid}", (Guid business, HttpContext context) =>
            UseStore(context, async (store, subject, cancel) =>
                await store.DirectoryAsync(subject, business, cancel) is { } directory
                    ? Results.Ok(directory) : Results.NotFound()));
        access.MapPost("/businesses/{business:guid}/users/{id:guid}/grant",
            (Guid business, Guid id, VersionRequest body, HttpContext context) => Write(context, business, id, body, true));
        access.MapPost("/businesses/{business:guid}/users/{id:guid}/disable",
            (Guid business, Guid id, VersionRequest body, HttpContext context) => Write(context, business, id, body, false));
    }

    private static Task<IResult> Scopes(HttpContext context) =>
        UseStore(context, async (store, subject, cancel) => Results.Ok(await store.ScopesAsync(subject, cancel)));

    private static Task<IResult> Write(HttpContext context, Guid business, Guid id, VersionRequest request, bool enableAdmin) =>
        request.ExpectedVersion is > 0
            ? UseStore(context, async (store, subject, cancel) =>
                Result(await store.ChangeAsync(subject, business, id, request.ExpectedVersion.Value, enableAdmin, cancel)))
            : Task.FromResult(Results.BadRequest());

    private static async Task<IResult> UseStore(HttpContext context,
        Func<AccessStore, string, CancellationToken, Task<IResult>> action)
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = context.User.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject)) return Results.Challenge();
        if (context.RequestServices.GetService<AccessStore>() is not { } store) return ApiApplication.NotReady();
        try
        {
            return await action(store, subject, context.RequestAborted);
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private static IResult Result(JsonElement? data) => data?.GetProperty("status").GetString() switch
    {
        "ok" => Results.Ok(data),
        "not_found" => Results.NotFound(data),
        "invalid_request" => Results.BadRequest(data),
        "conflict" or "last_admin" or "disabled" => Results.Conflict(data),
        _ => ApiApplication.NotReady()
    };

    private sealed record VersionRequest(long? ExpectedVersion);
}
