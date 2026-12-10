using System.Security.Claims;
using Bilsoft.Kuyumculuk.Api.Accounts;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Documents;

internal static class DocumentEndpoints
{
    public static void MapDocumentEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/v1/admin/branches/{branchId:long}/documents").RequireAuthorization();
        group.MapGet("/settings", (long branchId, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.SettingsAsync(subject, branchId, null, cancel)));
        group.MapPost("/settings", (long branchId, DocumentSettings input, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.SettingsAsync(subject, branchId, input, cancel)));
        group.MapGet("/customers/{id:guid}", (long branchId, Guid id, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.CustomerAsync(subject, branchId, id, null, cancel)));
        group.MapPost("/customers/{id:guid}", (long branchId, Guid id, BillingParty input, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.CustomerAsync(subject, branchId, id, input, cancel)));
        group.MapGet("/receipts/{kind}/{id:guid}", (long branchId, string kind, Guid id, HttpContext context) =>
            kind is "sale" or "entry" or "custody_acceptance" or "custody_delivery"
                ? Run(context, (store, subject, cancel) => store.ReceiptAsync(subject, branchId, id, kind, cancel))
                : Task.FromResult(Results.NotFound()));
        group.MapGet("/sales/{id:guid}", (long branchId, Guid id, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.OutgoingAsync(subject, branchId, id, "read", null, cancel)));
        group.MapPost("/sales/{id:guid}", (long branchId, Guid id, ActionInput input, HttpContext context) =>
            input.Action is "draft" or "send" or "status" or "cancel" or "refund"
                ? Run(context, (store, subject, cancel) => store.OutgoingAsync(subject, branchId, id, input.Action, input.Kind, cancel))
                : Task.FromResult(Results.BadRequest(new { status = "invalid_document_action" })));
        group.MapGet("/purchases/{id:guid}", (long branchId, Guid id, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.IncomingAsync(subject, branchId, id, null, cancel)));
        group.MapPost("/purchases/{id:guid}", (long branchId, Guid id, IncomingInput input, HttpContext context) =>
            Run(context, (store, subject, cancel) => store.IncomingAsync(subject, branchId, id, input, cancel)));
    }

    private static async Task<IResult> Run<T>(HttpContext context,
        Func<DocumentStore, string, CancellationToken, Task<AccountResult<T>>> action) where T : class
    {
        context.Response.Headers.CacheControl = "no-store";
        var subject = context.User.FindFirstValue("sub");
        if (string.IsNullOrWhiteSpace(subject))
        {
            return Results.Challenge();
        }
        if (context.RequestServices.GetService<DocumentStore>() is not { } store)
        {
            return ApiApplication.NotReady();
        }

        try
        {
            var result = await action(store, subject, context.RequestAborted);
            return result.Status switch
            {
                "created" => Results.Json(result.Value, statusCode: StatusCodes.Status201Created),
                "found" or "saved" => Results.Ok(result.Value),
                "not_found" => Results.NotFound(),
                "forbidden" => Results.StatusCode(StatusCodes.Status403Forbidden),
                "invalid_billing_party" or "invalid_document_settings" or "invalid_document_kind" or "invalid_incoming_document" =>
                    Results.BadRequest(new { result.Status }),
                _ => Results.Conflict(new { result.Status })
            };
        }
        catch (NpgsqlException)
        {
            return ApiApplication.NotReady();
        }
    }

    private sealed record ActionInput(string? Action, string? Kind);
}
