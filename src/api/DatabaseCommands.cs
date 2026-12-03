using Npgsql;

namespace Bilsoft.Kuyumculuk.Api;

internal static class DatabaseCommands
{
    public static Task SetBranchScopeAsync(NpgsqlTransaction transaction, long branchId, CancellationToken cancellationToken) =>
        ExecuteAsync(transaction, cancellationToken, "SELECT set_config('pricing.branch_id', $1::bigint::text, true)", branchId);

    public static Task SetSubjectAsync(NpgsqlTransaction transaction, string subject, CancellationToken cancellationToken) =>
        ExecuteAsync(transaction, cancellationToken, "SELECT set_config('pricing.auth_subject', $1, true)", subject);

    public static async Task ExecuteAsync(
        NpgsqlTransaction transaction, CancellationToken cancellationToken, string sql, params object[] values)
    {
        await using var command = Command(transaction, sql, values);
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    public static NpgsqlCommand Command(NpgsqlTransaction transaction, string sql, params object[] values)
    {
        var command = new NpgsqlCommand(sql, transaction.Connection, transaction);
        foreach (var value in values)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = value });
        }

        return command;
    }
}
