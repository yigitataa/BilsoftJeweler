using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;
using NpgsqlTypes;
using System.Text.Json;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.StockOperations;

internal sealed partial class StockOperationsStore
{
    private const string CountColumns = """
        id, started_at, started_by, finished_at, finished_by, applied_at, applied_by, reason
        """;

    public Task<StockOpsResult<List<CountHeader>>> CountsAsync(string subject, long branch, CancellationToken cancel) =>
        InBranchAsync<List<CountHeader>>(subject, branch, null, async (transaction, _) =>
        {
            await using var command = Command(transaction, $"""
                SELECT {CountColumns} FROM stock_ops.count_session WHERE branch_id = $1 ORDER BY started_at DESC, id
                """, branch);
            await using var reader = await command.ExecuteReaderAsync(cancel);
            List<CountHeader> counts = [];
            while (await reader.ReadAsync(cancel)) counts.Add(ReadHeader(reader));
            return new("found", counts);
        }, cancel);

    public Task<StockOpsResult<CountView>> CountAsync(string subject, long branch, Guid id, CancellationToken cancel) =>
        InBranchAsync<CountView>(subject, branch, null, async (transaction, _) =>
            await ReadCountAsync(transaction, branch, id, cancel) is { } count ? new("found", count) : new("not_found"), cancel);

    public Task<StockOpsResult<CountView>> StartCountAsync(string subject, long branch, Guid id, CancellationToken cancel) =>
        InBranchAsync<CountView>(subject, branch, p => p.CanCount, async (transaction, _) =>
        {
            if (await ReadCountAsync(transaction, branch, id, cancel) is { } saved)
                return saved.Header.StartedBy == subject ? new("replayed", saved) : new("request_conflict");
            await using var start = Command(transaction, """
                INSERT INTO stock_ops.count_session (branch_id, id, movement_cutoff, started_by, started_at)
                VALUES ($1, $2, (SELECT COALESCE(max(id),0) FROM inventory.stock_movement WHERE branch_id = $1), $3, $4)
                ON CONFLICT DO NOTHING RETURNING id
                """, branch, id, subject, clock.UtcNow());
            if (await start.ExecuteScalarAsync(cancel) is not Guid) return new("count_already_open");
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO stock_ops.count_expected (branch_id, session_id, piece_id)
                SELECT branch_id, $2, id FROM inventory.piece WHERE branch_id = $1 AND sellable
                """, branch, id);
            return new("created", await ReadCountAsync(transaction, branch, id, cancel));
        }, cancel, write: true);

    public Task<StockOpsResult<CountScanResult>> ScanCountAsync(string subject, long branch, Guid id, string barcode,
        CancellationToken cancel) =>
        InBranchAsync<CountScanResult>(subject, branch, p => p.CanCount, async (transaction, _) =>
        {
            var count = await ReadCountAsync(transaction, branch, id, cancel);
            if (count is null) return new("not_found");
            if (count.Header.FinishedAt is not null) return new("invalid_transition");
            if (count.Rows.Any(row => row.Barcode == barcode && row.Scanned) || count.Issues.Any(issue => issue.Barcode == barcode))
                return new("replayed", new("duplicate_barcode", count));

            long? piece = null;
            var issue = InventoryEndpoints.NormalizeBarcode(barcode) is null ? "invalid_barcode" : null;
            if (issue is null)
            {
                await using var command = Command(transaction, """
                    SELECT id FROM inventory.piece
                    WHERE branch_id = $1 AND barcode = $2 AND custody <> 'transferred' ORDER BY id DESC LIMIT 1
                    """, branch, barcode);
                piece = (long?)await command.ExecuteScalarAsync(cancel);
                if (piece is null)
                {
                    await using var elsewhere = Command(transaction, "SELECT stock_ops.other_branch_barcode($1, $2)", branch, barcode);
                    issue = await elsewhere.ExecuteScalarAsync(cancel) is true ? "other_branch" : "unknown_barcode";
                }
            }
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO stock_ops.count_scan (branch_id, session_id, barcode, piece_id, issue, actor, scanned_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7)
                """, branch, id, barcode, new NpgsqlParameter<long?> { NpgsqlDbType = NpgsqlDbType.Bigint, TypedValue = piece },
                new NpgsqlParameter<string?> { NpgsqlDbType = NpgsqlDbType.Text, TypedValue = issue }, subject, clock.UtcNow());
            return new("created", new(issue ?? "scanned", (await ReadCountAsync(transaction, branch, id, cancel))!));
        }, cancel, write: true);

    public Task<StockOpsResult<CountView>> FinishCountAsync(string subject, long branch, Guid id, CancellationToken cancel) =>
        InBranchAsync<CountView>(subject, branch, p => p.CanCount, async (transaction, _) =>
        {
            var count = await ReadCountAsync(transaction, branch, id, cancel);
            if (count is null) return new("not_found");
            if (count.Header.FinishedAt is not null) return new("replayed", count);
            await ExecuteAsync(transaction, cancel, """
                UPDATE stock_ops.count_session SET finished_at = $3, finished_by = $4 WHERE branch_id = $1 AND id = $2
                """, branch, id, clock.UtcNow(), subject);
            return new("created", await ReadCountAsync(transaction, branch, id, cancel));
        }, cancel, write: true);

    public Task<StockOpsResult<CountView>> ReviewCountAsync(string subject, long branch, Guid id, CountReview input,
        CancellationToken cancel) =>
        InBranchAsync<CountView>(subject, branch, p => p.CanManageStock, async (transaction, _) =>
        {
            var count = await ReadCountAsync(transaction, branch, id, cancel);
            if (count is null) return new("not_found");
            if (count.Header.FinishedAt is null || count.Header.AppliedAt is not null) return new("invalid_transition");
            var row = count.Rows.SingleOrDefault(row => row.Barcode == input.Barcode && row.Conflict);
            if (row is null || row.Version != input.Version) return new("count_changed", count);
            if (!ReviewAllowed(row, input.Decision)) return new("invalid_decision", count);
            if (row.Decision == input.Decision && row.ReviewReason == input.Reason) return new("replayed", count);
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO stock_ops.count_review (branch_id, session_id, barcode, version, decision, reason, actor, reviewed_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
                """, branch, id, row.Barcode, row.Version, input.Decision, input.Reason, subject, clock.UtcNow());
            return new("created", await ReadCountAsync(transaction, branch, id, cancel));
        }, cancel, write: true);

    public Task<StockOpsResult<CountView>> ApplyCountAsync(string subject, long branch, Guid id, string reason, CancellationToken cancel) =>
        InBranchAsync<CountView>(subject, branch, p => p.CanManageStock, async (transaction, _) =>
        {
            var count = await ReadCountAsync(transaction, branch, id, cancel);
            if (count is null) return new("not_found");
            if (count.Header.AppliedAt is not null)
                return count.Header.AppliedBy == subject && count.Header.Reason == reason ? new("replayed", count) : new("request_conflict");
            if (count.Header.FinishedAt is null) return new("invalid_transition");
            if (count.Rows.Any(row => row.Conflict && row.Decision is null)) return new("count_review_required", count);

            var now = clock.UtcNow();
            foreach (var row in count.Rows)
            {
                var decision = row.Conflict ? row.Decision :
                    row.Expected && !row.Scanned && row.State == "stock" ? "missing" :
                    !row.Expected && row.Scanned && row.State == "missing" ? "found" : "keep";
                if (decision is not ("missing" or "found")) continue;
                await using var change = Command(transaction, """
                    UPDATE inventory.piece SET custody = $3
                    WHERE branch_id = $1 AND id = $2 AND custody = $4
                        AND active_sale_id IS NULL AND NOT supplier_returned
                    """, branch, row.PieceId, decision == "missing" ? "missing" : "stock", row.State);
                if (await change.ExecuteNonQueryAsync(cancel) != 1) return new("count_changed");
                await ExecuteAsync(transaction, cancel, """
                    INSERT INTO inventory.stock_movement (branch_id, piece_id, kind, count_id, reason, actor_subject, occurred_at)
                    VALUES ($1,$2,$3,$4,$5,$6,$7)
                    """, branch, row.PieceId, decision == "missing" ? "count_out" : "count_in", id, row.ReviewReason ?? reason, subject, now);
            }
            var applied = count with { Header = count.Header with { AppliedAt = now, AppliedBy = subject, Reason = reason } };
            await ExecuteAsync(transaction, cancel, """
                UPDATE stock_ops.count_session SET applied_at = $3, applied_by = $4, reason = $5, result = $6::jsonb
                WHERE branch_id = $1 AND id = $2
                """, branch, id, now, subject, reason, JsonSerializer.Serialize(applied, Json));
            return new("created", applied);
        }, cancel, write: true);

    private static bool ReviewAllowed(CountRow row, string decision) => decision switch
    {
        "keep" => true,
        "missing" => !row.Scanned && row.State == "stock",
        "found" => row.Scanned && row.State == "missing",
        _ => false
    };

    private static CountHeader ReadHeader(NpgsqlDataReader reader) => new(reader.GetGuid(0), Stamp(reader, 1), reader.GetString(2),
        OptionalStamp(reader, 3), Text(reader, 4), OptionalStamp(reader, 5), Text(reader, 6), Text(reader, 7));

    private static async Task<CountView?> ReadCountAsync(NpgsqlTransaction transaction, long branch, Guid id, CancellationToken cancel)
    {
        CountHeader header;
        await using (var command = Command(transaction, $"""
            SELECT {CountColumns}, result::text FROM stock_ops.count_session WHERE branch_id = $1 AND id = $2
            """, branch, id))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            if (!await reader.ReadAsync(cancel)) return null;
            if (Text(reader, 8) is { } saved) return JsonSerializer.Deserialize<CountView>(saved, Json);
            header = ReadHeader(reader);
        }

        List<CountRow> rows = [];
        await using (var command = Command(transaction, """
            WITH codes AS (
                SELECT i.barcode, true AS expected, false AS scanned
                FROM stock_ops.count_expected e JOIN inventory.piece i ON (i.branch_id,i.id) = (e.branch_id,e.piece_id)
                WHERE (e.branch_id,e.session_id) = ($1,$2)
                UNION ALL
                SELECT barcode, false, true FROM stock_ops.count_scan WHERE (branch_id,session_id) = ($1,$2) AND issue IS NULL
            ), compared AS (
                SELECT barcode, bool_or(expected) AS expected, bool_or(scanned) AS scanned FROM codes GROUP BY barcode
            ), current AS (
                SELECT c.*, i.id, p.name, v.last_id,
                    CASE WHEN i.sellable THEN 'stock' WHEN i.active_sale_id IS NOT NULL THEN 'sold'
                         WHEN i.supplier_returned THEN 'supplier_returned' ELSE i.custody END AS state,
                    initial.movement_cutoff
                FROM compared c
                JOIN LATERAL (SELECT * FROM inventory.piece i WHERE i.branch_id = $1 AND i.barcode = c.barcode
                              ORDER BY i.id DESC LIMIT 1) i ON true
                JOIN inventory.product p ON (p.branch_id,p.id) = (i.branch_id,i.product_id)
                JOIN stock_ops.count_session initial ON (initial.branch_id,initial.id) = ($1,$2)
                CROSS JOIN LATERAL (SELECT COALESCE(max(id),0) AS last_id FROM inventory.stock_movement
                                    WHERE (branch_id,piece_id) = (i.branch_id,i.id)) v
            ), versioned AS (
                SELECT *, concat(id, ':', last_id, ':', state) AS version,
                    (last_id > movement_cutoff OR state NOT IN ('stock','missing')) AS conflict
                FROM current
            )
            SELECT c.barcode, c.name, c.expected, c.scanned, c.id, c.state, c.version, c.conflict,
                   r.decision, r.reason, r.actor, r.reviewed_at
            FROM versioned c
            LEFT JOIN LATERAL (
                SELECT decision, reason, actor, reviewed_at FROM stock_ops.count_review r
                WHERE (r.branch_id,r.session_id,r.barcode,r.version) = ($1,$2,c.barcode,c.version)
                ORDER BY r.id DESC LIMIT 1
            ) r ON true ORDER BY c.barcode
            """, branch, id))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            while (await reader.ReadAsync(cancel))
                rows.Add(new(reader.GetString(0), reader.GetString(1), reader.GetBoolean(2), reader.GetBoolean(3),
                    reader.GetInt64(4), reader.GetString(5), reader.GetString(6), reader.GetBoolean(7),
                    Text(reader, 8), Text(reader, 9), Text(reader, 10), OptionalStamp(reader, 11)));
        }

        List<CountIssue> issues = [];
        await using (var command = Command(transaction, """
            SELECT barcode, issue FROM stock_ops.count_scan WHERE (branch_id,session_id) = ($1,$2) AND issue IS NOT NULL ORDER BY scanned_at,barcode
            """, branch, id))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            while (await reader.ReadAsync(cancel)) issues.Add(new(reader.GetString(0), reader.GetString(1)));
        }
        return new(header, rows, issues);
    }
}

internal sealed record CountHeader(Guid Id, DateTimeOffset StartedAt, string StartedBy, DateTimeOffset? FinishedAt,
    string? FinishedBy, DateTimeOffset? AppliedAt, string? AppliedBy, string? Reason);
internal sealed record CountRow(string Barcode, string Name, bool Expected, bool Scanned, long PieceId, string State, string Version,
    bool Conflict, string? Decision, string? ReviewReason, string? ReviewedBy, DateTimeOffset? ReviewedAt);
internal sealed record CountIssue(string Barcode, string Reason);
internal sealed record CountView(CountHeader Header, List<CountRow> Rows, List<CountIssue> Issues);
internal sealed record CountScanResult(string ScanStatus, CountView Count);
internal sealed record CountReview(string Barcode, string Version, string Decision, string Reason);
