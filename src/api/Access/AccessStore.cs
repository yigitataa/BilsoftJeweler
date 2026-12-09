using System.Data;
using System.Text.Json;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Access;

internal sealed class AccessStore(NpgsqlDataSource dataSource)
{
    public Task<JsonElement?> ScopesAsync(string subject, CancellationToken cancel) =>
        ReadAsync(subject, cancel, "SELECT access_admin.scopes()::text");

    public Task<JsonElement?> DirectoryAsync(string subject, Guid business, CancellationToken cancel) =>
        ReadAsync(subject, cancel, "SELECT access_admin.directory($1)::text", business);

    public Task<JsonElement?> ChangeAsync(string subject, Guid business, Guid target, long version,
        bool enableAdmin, CancellationToken cancel) =>
        ReadAsync(subject, cancel, "SELECT access_admin.set_business_access($1, $2, $3, $4)::text",
            business, target, version, enableAdmin);

    private async Task<JsonElement?> ReadAsync(string subject, CancellationToken cancel, string sql, params object[] values)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancel);
        await SetSubjectAsync(transaction, subject, cancel);
        await using var command = Command(transaction, sql, values);
        var result = await command.ExecuteScalarAsync(cancel);
        await transaction.CommitAsync(cancel);
        return result is string text ? JsonSerializer.Deserialize<JsonElement>(text) : null;
    }
}
