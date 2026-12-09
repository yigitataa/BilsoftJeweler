using System.Security.Claims;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Management;

internal static class StoreDayEndpoints
{
    public static void MapStoreDayEndpoints(this WebApplication app)
    {
        var branch = app.MapGroup("/api/v1/admin/branches/{branchId:long}").RequireAuthorization();
        branch.MapGet("/store-day", (long branchId, HttpContext context) =>
            ReadAsync(context, (store, subject) => store.ReadAsync(subject, branchId, context.RequestAborted)));
        branch.MapGet("/reports/{kind}", ReadReportAsync);
    }

    private static Task<IResult> ReadReportAsync(long branchId, string kind, HttpContext context) =>
        ReadAsync<IResult>(context, async (store, subject) =>
        {
            var query = context.Request.Query;
            if (query["period"].Count > 1 || query["from"].Count > 1 || query["to"].Count > 1 || query["party"].Count > 1)
            {
                return Results.BadRequest(new { status = "invalid_report_filter" });
            }
            var request = ReportRequest.Parse(kind, query["period"], query["from"], query["to"], query["party"],
                store.Today);
            if (request is null)
            {
                return Results.BadRequest(new { status = "invalid_report_filter" });
            }

            var report = await store.ReadReportAsync(subject, branchId, request, context.RequestAborted);
            return report is null ? Results.NotFound() : Results.Ok(report);
        });

    private static async Task<IResult> ReadAsync<T>(HttpContext context, Func<StoreDayStore, string, Task<T?>> read)
        where T : class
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
            return await read(store, subject) switch
            {
                null => Results.NotFound(),
                IResult result => result,
                var data => Results.Ok(data)
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }
}
