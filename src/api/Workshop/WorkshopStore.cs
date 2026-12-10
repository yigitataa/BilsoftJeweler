using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using Bilsoft.Kuyumculuk.Api.Accounts;
using Bilsoft.Kuyumculuk.Api.Cash;
using Npgsql;
using NpgsqlTypes;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Workshop;

internal sealed partial class WorkshopStore(NpgsqlDataSource dataSource, CashStore cash, CashClock clock)
{
    public Task<AccountResult<WorkshopSnapshot>> ListAsync(string subject, long branch, CancellationToken cancel) =>
        InBranchAsync<WorkshopSnapshot>(subject, branch, null, async (transaction, permissions) =>
            new("found", new(permissions, await ReadJobsAsync(transaction, branch, null, null, cancel),
                await ReadConversionsAsync(transaction, branch, null, cancel))), cancel);

    public Task<AccountResult<List<WorkshopJob>>> CustomerAsync(string subject, long branch, Guid customer, CancellationToken cancel) =>
        InBranchAsync<List<WorkshopJob>>(subject, branch, null, async (transaction, _) =>
        {
            var party = await AccountStore.FindPartyAsync(transaction, branch, customer, cancel);
            return party?.Kind == "customer"
                ? new("found", await ReadJobsAsync(transaction, branch, null, customer, cancel))
                : new("not_found");
        }, cancel);

    public Task<AccountResult<WorkshopJob>> OpenAsync(string subject, long branch, OpenJob input, CancellationToken cancel) =>
        InBranchAsync<WorkshopJob>(subject, branch, p => p.CanManage && (input.Deposit == 0 || p.CanCollect), async (transaction, _) =>
        {
            var hash = Hash(input);
            if (await FindEventAsync(transaction, branch, input.RequestId, cancel) is { } existing)
            {
                return existing.JobId == input.RequestId && existing.Hash == hash && existing.Actor == subject
                    ? new("replayed", await ReadJobAsync(transaction, branch, existing.JobId, cancel))
                    : new("request_conflict");
            }

            var party = await AccountStore.FindPartyAsync(transaction, branch, input.CustomerId, cancel);
            if (party?.Kind != "customer")
            {
                return new("not_found");
            }
            var now = clock.UtcNow();
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO workshop.job (branch_id, id, kind, customer_id, description, quantity,
                    physical_grams, metal_grams, fineness, target_date, amount)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                """, branch, input.RequestId, input.Kind, input.CustomerId, input.Description, input.Quantity,
                Optional(NpgsqlDbType.Numeric, input.PhysicalGrams), Optional(NpgsqlDbType.Numeric, input.MetalGrams),
                Optional(NpgsqlDbType.Smallint, input.Fineness), Optional(NpgsqlDbType.Date, input.TargetDate), input.Amount);
            await AddEventAsync(transaction, branch, input.RequestId, input.RequestId, input.Kind, "accepted", 1,
                input.Holder, input.Note, hash, subject, now, cancel);
            if (input.Deposit > 0)
            {
                var status = await PayAsync(transaction, branch, subject, input.RequestId, input.RequestId, "accepted",
                    CommerceCashKind.OrderDeposit, "deposit", input.Deposit, null, now, cancel);
                if (status != "created") return new(status);
            }
            return new("created", await ReadJobAsync(transaction, branch, input.RequestId, cancel));
        }, cancel);

    public Task<AccountResult<WorkshopJob>> ChangeAsync(string subject, long branch, Guid id, ChangeJob input,
        CancellationToken cancel) =>
        InBranchAsync<WorkshopJob>(subject, branch,
            p => p.CanManage && (input.Action != "cancelled" || p.CanCancel) &&
                (input.Action != "collected" || p.CanCollect), async (transaction, permissions) =>
        {
            var job = await ReadJobAsync(transaction, branch, id, cancel);
            if (job is null) return new("not_found");

            var hash = Hash(input);
            if (await FindEventAsync(transaction, branch, input.RequestId, cancel) is { } existing)
            {
                return existing.JobId == id && existing.Hash == hash && existing.Actor == subject
                    ? new("replayed", job) : new("request_conflict");
            }

            if ((job.Kind, input.Action) is ("repair", "ready" or "delivered") or ("custody", "delivered") &&
                input.Holder is null) return new("invalid_request");

            var remaining = decimal.Parse(job.Remaining, CultureInfo.InvariantCulture);
            var deposit = job.Payments.SingleOrDefault(p => p.Kind == "deposit");
            var refund = deposit is null ? 0 : decimal.Parse(deposit.Amount, CultureInfo.InvariantCulture);
            var (amount, cashKind, paymentKind) = (job.Kind, job.Status, input.Action) switch
            {
                ("custody", "accepted", "delivered") => (0m, default, ""),
                ("repair", "accepted", "sent") => (0m, default, ""),
                ("repair", "sent", "ready") => (0m, default, ""),
                ("repair", "ready", "collected") when remaining > 0 => (remaining, CommerceCashKind.RepairFee, "repair_fee"),
                ("repair", "ready", "delivered") when remaining == 0 => (0m, default, ""),
                ("order", "accepted", "ready") => (0m, default, ""),
                ("order", "ready", "delivered") => (remaining, CommerceCashKind.OrderBalance, "order_balance"),
                ("order", "accepted" or "ready", "cancelled") => (refund, CommerceCashKind.OrderDepositRefund, "deposit_refund"),
                _ => (-1m, default, "")
            };
            if (amount < 0) return new("invalid_transition");
            var requiresConfirmation = input.Action == "cancelled" || input.Action == "collected" ||
                (job.Kind == "order" && input.Action == "delivered");
            if (requiresConfirmation && amount != input.ExpectedCash) return new("cash_amount_changed");
            if (amount > 0 && input.Action != "cancelled" && !permissions.CanCollect) return new("forbidden");
            var now = clock.UtcNow();
            if (amount > 0 && input.Action == "cancelled")
            {
                var open = await CashStore.RequireOpenDayAsync(transaction, branch, now, cancel);
                if (open.Value is null) return new(open.Status);
                if (await CashStore.AvailableCashAsync(transaction, branch, open.Value.Id, cancel) < amount)
                    return new("insufficient_cash");
            }

            await AddEventAsync(transaction, branch, input.RequestId, id, job.Kind, input.Action, job.History.Count + 1,
                input.Holder, input.Note, hash, subject, now, cancel);
            if (amount > 0)
            {
                var status = await PayAsync(transaction, branch, subject, input.RequestId, id, input.Action, cashKind,
                    paymentKind, amount, input.Action == "cancelled" ? deposit?.Id : null, now, cancel);
                if (status != "created") return new(status);
            }
            return new("created", await ReadJobAsync(transaction, branch, id, cancel));
        }, cancel);

    private async Task<string> PayAsync(NpgsqlTransaction transaction, long branch, string subject, Guid eventId, Guid job,
        string action, CommerceCashKind cashKind, string kind, decimal amount, Guid? source, DateTimeOffset now, CancellationToken cancel)
    {
        var movement = await cash.AppendCommerceMovementAsync(transaction, subject, branch,
            new(eventId, cashKind, amount, job.ToString()), cancel, now);
        if (movement.Status != "created") return movement.Status == "replayed" ? "movement_conflict" : movement.Status;

        await ExecuteAsync(transaction, cancel, """
            INSERT INTO workshop.payment (branch_id, id, job_id, action, kind, amount, source_id)
            VALUES ($1,$2,$3,$4,$5,$6,$7)
            """, branch, eventId, job, action, kind, amount, OptionalId(source));
        return "created";
    }

    private static Task AddEventAsync(NpgsqlTransaction transaction, long branch, Guid id, Guid job, string kind, string action,
        int position, string? holder, string note, string hash, string subject, DateTimeOffset now, CancellationToken cancel) =>
        ExecuteAsync(transaction, cancel, """
            INSERT INTO workshop.job_event (branch_id, id, job_id, kind, action, position, holder, note, input_hash, actor_subject, occurred_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
            """, branch, id, job, kind, action, position, Optional(NpgsqlDbType.Text, holder), note, hash, subject, now);

    private static async Task<SavedEvent?> FindEventAsync(NpgsqlTransaction transaction, long branch, Guid id, CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT job_id, input_hash, actor_subject FROM workshop.job_event WHERE branch_id = $1 AND id = $2
            """, branch, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? new(reader.GetGuid(0), reader.GetString(1), reader.GetString(2)) : null;
    }

    private static async Task<WorkshopJob?> ReadJobAsync(NpgsqlTransaction transaction, long branch, Guid id, CancellationToken cancel) =>
        (await ReadJobsAsync(transaction, branch, id, null, cancel)).SingleOrDefault();

    private static async Task<List<WorkshopJob>> ReadJobsAsync(NpgsqlTransaction transaction, long branch, Guid? id, Guid? customer,
        CancellationToken cancel)
    {
        var jobs = new Dictionary<Guid, WorkshopJob>();
        await using (var command = Command(transaction, """
            SELECT j.id, j.kind, j.customer_id, p.name, j.description, j.quantity, j.physical_grams, j.metal_grams,
                   j.fineness, j.target_date, j.amount
            FROM workshop.job j JOIN accounts.party p ON (p.branch_id, p.id) = (j.branch_id, j.customer_id)
            JOIN workshop.job_event e ON (e.branch_id, e.job_id) = (j.branch_id, j.id) AND e.position = 1
            WHERE j.branch_id = $1 AND ($2 IS NULL OR j.id = $2) AND ($3 IS NULL OR j.customer_id = $3)
            ORDER BY e.occurred_at DESC, j.id
            """, branch, OptionalId(id), OptionalId(customer)))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            while (await reader.ReadAsync(cancel))
            {
                var jobId = reader.GetGuid(0);
                jobs.Add(jobId, new(jobId, reader.GetString(1), reader.GetGuid(2), reader.GetString(3), reader.GetString(4),
                    reader.GetInt32(5), reader.IsDBNull(6) ? null : Grams(reader.GetDecimal(6)),
                    reader.IsDBNull(7) ? null : Grams(reader.GetDecimal(7)), reader.IsDBNull(8) ? null : reader.GetInt16(8),
                    reader.IsDBNull(9) ? null : reader.GetFieldValue<DateOnly>(9), CashAmounts.Format(reader.GetDecimal(10)),
                    "", "", "", null, [], []));
            }
        }
        if (jobs.Count == 0) return [];

        var ids = jobs.Keys.ToArray();
        await using (var command = Command(transaction, """
            SELECT e.job_id, e.id, e.action, e.holder, e.note, e.actor_subject, e.occurred_at,
                   p.kind, p.amount, p.source_id, m.day_id
            FROM workshop.job_event e
            LEFT JOIN workshop.payment p ON (p.branch_id, p.id) = (e.branch_id, e.id)
            LEFT JOIN cash.movement m ON (m.branch_id, m.id) = (p.branch_id, p.id)
            WHERE e.branch_id = $1 AND e.job_id = ANY($2) ORDER BY e.job_id, e.position
            """, branch, ids))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            while (await reader.ReadAsync(cancel))
            {
                var job = jobs[reader.GetGuid(0)];
                var eventId = reader.GetGuid(1);
                job.History.Add(new(eventId, reader.GetString(2), Text(reader, 3), reader.GetString(4),
                    reader.GetString(5), reader.GetFieldValue<DateTimeOffset>(6)));
                if (!reader.IsDBNull(7))
                {
                    job.Payments.Add(new(eventId, reader.GetString(7), CashAmounts.Format(reader.GetDecimal(8)),
                        reader.IsDBNull(9) ? null : reader.GetGuid(9), reader.GetGuid(10)));
                }
            }
        }
        return jobs.Values.Select(job =>
        {
            var latest = job.History.Last(e => e.Action != "collected");
            var net = job.Payments.Sum(p => decimal.Parse(p.Amount, CultureInfo.InvariantCulture) *
                (p.Kind == "deposit_refund" ? -1 : 1));
            var due = latest.Action == "cancelled" ? 0 : decimal.Parse(job.Amount, CultureInfo.InvariantCulture) - net;
            return job with { Status = latest.Action, Holder = latest.Holder,
                Collected = CashAmounts.Format(net), Remaining = CashAmounts.Format(due) };
        }).ToList();
    }

    private async Task<AccountResult<T>> InBranchAsync<T>(string subject, long branch, Func<WorkshopPermissions, bool>? mayWrite,
        Func<NpgsqlTransaction, WorkshopPermissions, Task<AccountResult<T>>> action, CancellationToken cancel) where T : class
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(
            mayWrite is null ? IsolationLevel.RepeatableRead : IsolationLevel.ReadCommitted, cancel);
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, branch, cancel);
        WorkshopPermissions permissions;
        await using (var command = Command(transaction, """
            SELECT can_manage_accounts, can_collect_receivables, can_return_sale, can_manage_gold AND can_receive_stock
            FROM pricing.branch_membership WHERE branch_id = $1 AND subject = $2
            """, branch, subject))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            if (!await reader.ReadAsync(cancel)) return new("not_found");
            permissions = new(reader.GetBoolean(0), reader.GetBoolean(1), reader.GetBoolean(2), reader.GetBoolean(3));
        }
        if (mayWrite is not null)
        {
            if (!mayWrite(permissions)) return new("forbidden");
            await CashStore.LockBranchAsync(transaction, branch, cancel);
        }
        var result = await action(transaction, permissions);
        if (result.Status == "created") await transaction.CommitAsync(cancel);
        return result;
    }

    private static NpgsqlParameter Optional(NpgsqlDbType type, object? value) => new() { NpgsqlDbType = type, Value = value ?? DBNull.Value };
    private static string Hash<T>(T value) => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(value)));
    private static string? Text(NpgsqlDataReader reader, int index) => reader.IsDBNull(index) ? null : reader.GetString(index);
    private static string Grams(decimal value) => value.ToString("F3", CultureInfo.InvariantCulture);
    private sealed record SavedEvent(Guid JobId, string Hash, string Actor);
}
