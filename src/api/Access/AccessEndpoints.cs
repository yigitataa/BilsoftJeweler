using System.Globalization;
using System.Net.Mail;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Access;

internal static class AccessEndpoints
{
    private static readonly HashSet<string> BranchRoles = ["SALES_CASH", "STOCK", "PRICING", "VIEWER"];

    public static void MapAccessEndpoints(this WebApplication app)
    {
        var access = app.MapGroup("/api/v1/admin/access").RequireAuthorization();
        access.MapGet("/scopes", (Delegate)Scopes);
        access.MapGet("/businesses/{business:guid}", (Guid business, HttpContext context) =>
            UseStore(context, async (store, subject, cancel) =>
                await store.DirectoryAsync(subject, business, cancel) is { } directory
                    ? Results.Ok(directory) : Results.NotFound()));
        access.MapPost("/businesses/{business:guid}/invitations", (Guid business, InviteRequest body, HttpContext context) =>
        {
            if (NormalizeEmail(body.Email) is not { } email || !TryAssignments(body.Access, out var grants))
            {
                return Task.FromResult(Results.BadRequest());
            }
            return Write(context, business, null, "invite", null, email, body.Access!.BusinessAdmin, grants);
        });
        access.MapPut("/businesses/{business:guid}/users/{id:guid}", (Guid business, Guid id, AssignRequest body, HttpContext context) =>
        {
            if (body.ExpectedVersion is not > 0 || !TryAssignments(body.Access, out var grants))
            {
                return Task.FromResult(Results.BadRequest());
            }
            return Write(context, business, id, "assign", body.ExpectedVersion, null, body.Access!.BusinessAdmin, grants);
        });
        access.MapPost("/businesses/{business:guid}/users/{id:guid}/disable",
            (Guid business, Guid id, VersionRequest body, HttpContext context) =>
                Versioned(context, business, id, body, "disable"));
        access.MapPost("/businesses/{business:guid}/users/{id:guid}/renew",
            (Guid business, Guid id, VersionRequest body, HttpContext context) =>
                Versioned(context, business, id, body, "renew"));
        access.MapPost("/claim", (ClaimRequest body, HttpContext context) =>
            UseStore(context, async (store, subject, cancel) =>
            {
                var email = VerifiedEmail(context.User);
                if (email is null) return Results.Json(new { status = "verified_email_required" }, statusCode: 403);
                if (body.Code is not { Length: 64 } code || !code.All(Uri.IsHexDigit))
                    return Results.BadRequest(new { status = "invalid_request" });
                var data = await store.ClaimAsync(subject, email, SHA256.HashData(Convert.FromHexString(code)), cancel);
                return Result(data);
            }));
    }

    private static Task<IResult> Scopes(HttpContext context) =>
        UseStore(context, async (store, subject, cancel) => Results.Ok(await store.ScopesAsync(subject, cancel)));

    private static Task<IResult> Versioned(HttpContext context, Guid business, Guid id, VersionRequest request, string action) =>
        request.ExpectedVersion is > 0
            ? Write(context, business, id, action, request.ExpectedVersion, null, null, [])
            : Task.FromResult(Results.BadRequest());

    private static Task<IResult> Write(HttpContext context, Guid business, Guid? id, string action,
        long? version, string? email, bool? admin, BranchAssignment[] grants) =>
        UseStore(context, async (store, subject, cancel) =>
        {
            var secret = action is "invite" or "renew" ? RandomNumberGenerator.GetBytes(32) : null;
            var data = await store.ChangeAsync(subject, business, id, action, version, email, admin, grants,
                secret is null ? null : SHA256.HashData(secret), cancel);
            if (secret is null || data is null || data.Value.GetProperty("status").GetString() != "ok")
                return Result(data);

            var user = data.Value.GetProperty("user");
            var provisioner = context.RequestServices.GetRequiredService<DirectoryProvisioning>();
            var provisioning = await provisioner.CreateAsync(user.GetProperty("email").GetString()!, cancel);
            return Results.Json(new { status = "ok", user, code = Convert.ToHexStringLower(secret), provisioning },
                statusCode: action == "invite" ? 201 : 200);
        });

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
        "conflict" or "last_admin" or "disabled" or "email_exists" or "already_member" => Results.Conflict(data),
        _ => ApiApplication.NotReady()
    };

    private static string? VerifiedEmail(ClaimsPrincipal principal)
    {
        var checks = principal.FindAll("email_verified").ToArray();
        var addresses = principal.FindAll("email").ToArray();
        return checks is [{ ValueType: ClaimValueTypes.Boolean } claim] && bool.TryParse(claim.Value, out var verified) &&
            verified && addresses is [{ ValueType: ClaimValueTypes.String } email]
            ? NormalizeEmail(email.Value) : null;
    }

    private static string? NormalizeEmail(string? email)
    {
        var value = email?.Trim();
        return value is { Length: >= 3 and <= 254 } && value.All(c => c is > ' ' and < '\x7F') &&
            MailAddress.TryCreate(value, out var address) && value == address.Address
            ? value.ToLowerInvariant() : null;
    }

    private static bool TryAssignments(AssignmentRequest? request, out BranchAssignment[] normalized)
    {
        normalized = [];
        if (request?.BusinessAdmin is not { } administrator || request.Assignments is not { Length: <= 200 } assignments ||
            administrator != (assignments.Length == 0))
            return false;

        var grants = new List<BranchAssignment>(assignments.Length);
        var ids = new HashSet<long>();
        foreach (var assignment in assignments)
        {
            if (assignment is null ||
                !long.TryParse(assignment.BranchId, NumberStyles.None, CultureInfo.InvariantCulture, out var branch) ||
                branch <= 0 || !ids.Add(branch) || assignment.Roles is not { Length: >= 1 and <= 4 } roles ||
                roles.Any(role => !BranchRoles.Contains(role)) || roles.Distinct().Count() != roles.Length)
                return false;
            grants.Add(new(branch, roles));
        }
        normalized = grants.ToArray();
        return true;
    }

    private sealed record ClaimRequest(string? Code);
    private sealed record InviteRequest(string? Email, AssignmentRequest? Access);
    private sealed record AssignRequest(long? ExpectedVersion, AssignmentRequest? Access);
    private sealed record VersionRequest(long? ExpectedVersion);
    private sealed record AssignmentRequest(bool? BusinessAdmin, RequestedBranch?[]? Assignments);
    private sealed record RequestedBranch(string? BranchId, string[]? Roles);
}
