using System.Data;
using System.Text.Json;
using Npgsql;
using NpgsqlTypes;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Access;

internal sealed class AccessStore(NpgsqlDataSource dataSource)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public Task<JsonElement?> ScopesAsync(string subject, CancellationToken cancel) =>
        ReadAsync(subject, cancel, "SELECT access_admin.scopes()::text");

    public Task<JsonElement?> DirectoryAsync(string subject, Guid business, CancellationToken cancel) =>
        ReadAsync(subject, cancel, "SELECT access_admin.directory($1)::text", business);

    public Task<JsonElement?> ChangeAsync(string subject, Guid business, Guid? target, string operation,
        long? version, string? email, bool? administrator, BranchAssignment[] grants, byte[]? codeHash,
        CancellationToken cancel) =>
        ReadAsync(subject, cancel, "SELECT access_admin.change_access($1, $2, $3, $4, $5, $6, $7, $8)::text",
            business, OptionalId(target), operation,
            new NpgsqlParameter<long?> { NpgsqlDbType = NpgsqlDbType.Bigint, TypedValue = version },
            new NpgsqlParameter<string?> { NpgsqlDbType = NpgsqlDbType.Text, TypedValue = email },
            new NpgsqlParameter<bool?> { NpgsqlDbType = NpgsqlDbType.Boolean, TypedValue = administrator },
            new NpgsqlParameter<string> { NpgsqlDbType = NpgsqlDbType.Jsonb, TypedValue = JsonSerializer.Serialize(grants, Json) },
            new NpgsqlParameter<byte[]?> { NpgsqlDbType = NpgsqlDbType.Bytea, TypedValue = codeHash });

    public Task<JsonElement?> ClaimAsync(string subject, string email, byte[] codeHash, CancellationToken cancel) =>
        ReadAsync(subject, cancel, "SELECT access_admin.claim_invitation($1, $2)::text", email, codeHash);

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

internal sealed record BranchAssignment(long BranchId, string[] Roles);
