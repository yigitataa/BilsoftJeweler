using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using Bilsoft.Kuyumculuk.Api.Cash;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.StockOperations;

internal sealed partial class StockOperationsStore(NpgsqlDataSource dataSource, CashClock clock)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public Task<StockOpsResult<StockOpsAccess>> AccessAsync(string subject, long branch, CancellationToken cancel) =>
        InBranchAsync<StockOpsAccess>(subject, branch, null, (_, access) => Task.FromResult(new StockOpsResult<StockOpsAccess>("found", access)), cancel);

    private async Task<StockOpsResult<T>> InBranchAsync<T>(string subject, long branch, Func<StockOpsAccess, bool>? permit,
        Func<NpgsqlTransaction, StockOpsAccess, Task<StockOpsResult<T>>> action, CancellationToken cancel, bool write = false)
        where T : class
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(
            write ? IsolationLevel.ReadCommitted : IsolationLevel.RepeatableRead, cancel);
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, branch, cancel);
        var access = await ReadAccessAsync(transaction, subject, branch, cancel);
        if (access is null) return new("not_found");
        if (permit is not null && !permit(access)) return new("forbidden");
        if (write) await CashStore.LockBranchAsync(transaction, branch, cancel);
        var result = await action(transaction, access);
        if (result.Status == "created") await transaction.CommitAsync(cancel);
        return result;
    }

    private static async Task<StockOpsAccess?> ReadAccessAsync(NpgsqlTransaction transaction, string subject, long branch,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT can_receive_stock, can_receive_stock AND can_write_catalog,
                   can_receive_stock AND can_write_catalog AND can_manage_accounts AND can_open_cash
            FROM pricing.branch_membership WHERE subject = $1 AND branch_id = $2
            """, subject, branch);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? new(reader.GetBoolean(0), reader.GetBoolean(1), reader.GetBoolean(2)) : null;
    }

    private static string Digest<T>(T value) => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(value, Json)));
    private static string? Text(NpgsqlDataReader reader, int column) => reader.IsDBNull(column) ? null : reader.GetString(column);
    private static Guid? Id(NpgsqlDataReader reader, int column) => reader.IsDBNull(column) ? null : reader.GetGuid(column);
    private static DateTimeOffset Stamp(NpgsqlDataReader reader, int column) => reader.GetFieldValue<DateTimeOffset>(column);
    private static DateTimeOffset? OptionalStamp(NpgsqlDataReader reader, int column) => reader.IsDBNull(column) ? null : Stamp(reader, column);
}

internal sealed record StockOpsAccess(bool CanCount, bool CanManageStock, bool CanImport);
internal sealed record StockOpsResult<T>(string Status, T? Value = default) where T : class;
