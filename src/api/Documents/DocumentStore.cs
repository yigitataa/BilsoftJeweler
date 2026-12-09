using System.Text.Json;
using Bilsoft.Kuyumculuk.Api.Accounts;
using Bilsoft.Kuyumculuk.Api.Cash;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Documents;

internal sealed partial class DocumentStore(NpgsqlDataSource source, CashClock clock,
    DocumentProviderOptions options)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    internal Task<AccountResult<DocumentSettings>> SettingsAsync(string subject, long branch, DocumentSettings? input,
        CancellationToken cancel) =>
        InBranchAsync<DocumentSettings>(subject, branch, manager: true, async (transaction, slug) =>
        {
            if (input is null)
            {
                return new("found", await ReadSettingsAsync(transaction, branch, slug, cancel));
            }

            var receipt = input.Receipt;
            var issuer = input.Issuer?.Normalize();
            if (receipt is null || !receipt.IsValid() || input.Issuer is not null && issuer is null)
            {
                return new("invalid_document_settings");
            }
            var saved = new DocumentSettings(receipt, issuer);
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO documents.branch_settings (branch_id, settings) VALUES ($1, $2::jsonb)
                ON CONFLICT (branch_id) DO UPDATE SET settings = EXCLUDED.settings
                """, branch, JsonSerializer.Serialize(saved, Json));
            return new("saved", saved);
        }, cancel);

    internal Task<AccountResult<BillingParty>> CustomerAsync(string subject, long branch, Guid id, BillingParty? input,
        CancellationToken cancel) =>
        InBranchAsync<BillingParty>(subject, branch, manager: true, async (transaction, _) =>
        {
            var customer = await AccountStore.FindPartyAsync(transaction, branch, id, cancel);
            if (customer?.Kind != "customer")
            {
                return new("not_found");
            }
            if (input is null)
            {
                return new("found", await ReadCustomerAsync(transaction, branch, id, cancel));
            }
            if (input.Normalize() is not { } profile)
            {
                return new("invalid_billing_party");
            }
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO documents.customer_profile (branch_id, party_id, profile) VALUES ($1, $2, $3::jsonb)
                ON CONFLICT (branch_id, party_id) DO UPDATE SET profile = EXCLUDED.profile
                """, branch, id, JsonSerializer.Serialize(profile, Json));
            return new("saved", profile);
        }, cancel);

    internal Task<AccountResult<DocumentView>> OutgoingAsync(string subject, long branch, Guid saleId, string action,
        string? kind, CancellationToken cancel) =>
        InBranchAsync<DocumentView>(subject, branch, manager: true, async (transaction, slug) =>
        {
            if (action != "read")
            {
                await LockAsync(transaction, $"documents:outgoing:{branch}:{saleId}", cancel);
            }
            var sale = await ReadSaleAsync(transaction, branch, saleId, cancel);
            if (sale is null)
            {
                return new("not_found");
            }
            var saved = await ReadOutgoingAsync(transaction, branch, saleId, cancel);
            DocumentView View(OutgoingDocument? document) => new(options.Provider is not null, document, sale.RefundId);

            if (action == "read")
            {
                return new("found", View(saved));
            }
            if (options.Provider is not { } provider)
            {
                return new("provider_disabled");
            }
            if (action == "draft")
            {
                if (kind is not ("invoice" or "archive"))
                {
                    return new("invalid_document_kind");
                }
                if (saved is not null)
                {
                    return saved.Kind == kind ? new("found", View(saved)) : new("document_exists");
                }
                if (sale.RefundId is not null)
                {
                    return new("sale_refunded");
                }
                var settings = await ReadSettingsAsync(transaction, branch, slug, cancel);
                var customerId = await SaleCustomerIdAsync(transaction, branch, saleId, cancel);
                var customer = customerId is { } id ? await ReadCustomerAsync(transaction, branch, id, cancel) : null;
                if (settings.Issuer?.IsComplete(mailbox: kind == "invoice") != true)
                {
                    return new("issuer_required");
                }
                if (customer?.IsComplete(mailbox: kind == "invoice") != true)
                {
                    return new("customer_billing_required");
                }

                var now = clock.UtcNow();
                var snapshot = new InvoiceSnapshot(settings.Issuer, customer, sale, CashClock.BusinessDate(now), "TRY");
                var document = new OutgoingDocument(Guid.NewGuid(), saleId, kind, "draft", snapshot, now, now, null, null, null);
                await ExecuteAsync(transaction, cancel, """
                    INSERT INTO documents.outgoing
                        (branch_id, sale_id, id, kind, state, snapshot, created_at, updated_at)
                    VALUES ($1, $2, $3, $4, 'draft', $5::jsonb, $6, $6)
                    """, branch, saleId, document.Id, kind, JsonSerializer.Serialize(snapshot, Json), now);
                return new("created", View(document));
            }
            if (saved is null)
            {
                return new("not_found");
            }
            if (saved.State is "cancelled" or "refunded" || action == "send" && saved.State == "sent")
            {
                return new("found", View(saved));
            }
            if (action == "send" && sale.RefundId is not null)
            {
                return new("sale_refunded");
            }

            var request = new ProviderRequest(transaction, branch, saved);
            ProviderDocument? result;
            try
            {
                // A definitive lookup precedes every transmission, including recovery after a timeout or process loss.
                result = await provider.FindAsync(request, cancel);
                switch (action)
                {
                    case "send" when result is null:
                        result = await provider.SendAsync(request, cancel);
                        break;
                    case "cancel" when result?.State == "sent":
                        result = await provider.CloseAsync(request, "cancelled", cancel);
                        break;
                    case "cancel" when result is null && saved.ProviderNumber is null:
                        result = new("cancelled", null);
                        break;
                    case "refund" when result?.State == "sent" && sale.RefundId is not null:
                        result = await provider.CloseAsync(request, "refunded", cancel);
                        break;
                    case "refund":
                        return new("refund_required");
                }
            }
            catch (TimeoutException)
            {
                result = new(saved.State == "sent" ? "sent" : "uncertain", saved.ProviderNumber, "provider_timeout");
            }
            if (result is null)
            {
                // A missing provider record after acknowledgement must never trigger a second send.
                return new("found", View(saved));
            }

            var refundId = result.State == "refunded" ? sale.RefundId : null;
            if (result.State == "refunded" && refundId is null)
            {
                return new("refund_required");
            }
            if (saved.State == result.State && saved.ProviderNumber == result.Number && saved.ErrorCode == result.Error)
            {
                return new("found", View(saved));
            }

            var updated = saved with
            {
                State = result.State, ProviderNumber = result.Number, ErrorCode = result.Error, RefundId = refundId,
                UpdatedAt = clock.UtcNow()
            };
            await ExecuteAsync(transaction, cancel, """
                UPDATE documents.outgoing SET state = $3, provider_number = $4, error_code = $5, refund_id = $6, updated_at = $7
                WHERE branch_id = $1 AND sale_id = $2
                """, branch, saleId, updated.State, OptionalText(updated.ProviderNumber), OptionalText(updated.ErrorCode),
                OptionalId(refundId), updated.UpdatedAt);
            return new("saved", View(updated));
        }, cancel);

    internal Task<AccountResult<IncomingView>> IncomingAsync(string subject, long branch, Guid purchaseId, IncomingInput? input,
        CancellationToken cancel) =>
        InBranchAsync<IncomingView>(subject, branch, manager: true, async (transaction, _) =>
        {
            if (input is not null)
            {
                await LockAsync(transaction, $"documents:incoming:{branch}", cancel);
            }
            await using var purchase = Command(transaction, """
                SELECT p.supplier_id, a.name, p.cost
                FROM accounts.purchase_document d
                JOIN accounts.purchase p ON (p.branch_id, p.id) = (d.branch_id, d.purchase_id)
                JOIN accounts.party a ON (a.branch_id, a.id) = (p.branch_id, p.supplier_id)
                WHERE d.branch_id = $1 AND d.id = $2 AND d.status = 'received'
                """, branch, purchaseId);
            await using var reader = await purchase.ExecuteReaderAsync(cancel);
            if (!await reader.ReadAsync(cancel))
            {
                return new("not_found");
            }
            var supplier = reader.GetGuid(0);
            var name = reader.GetString(1);
            var cost = reader.GetDecimal(2);
            await reader.DisposeAsync();

            var existing = await ReadIncomingAsync(transaction, branch, purchaseId, cancel);
            if (input is null)
            {
                return new("found", new(options.Provider is not null, existing));
            }
            if (options.Provider is null)
            {
                return new("provider_disabled");
            }
            var number = BillingParty.Clean(input.Number)?.ToUpperInvariant();
            if (input.Id == Guid.Empty || number is not { Length: >= 1 and <= 64 } ||
                !number.All(c => char.IsAsciiLetterOrDigit(c) || c == '-') ||
                !CashAmounts.TryRead(input.Amount, allowZero: false, out var amount) ||
                input.IssueDate == default)
            {
                return new("invalid_incoming_document");
            }
            if (amount != cost)
            {
                return new("incoming_total_mismatch");
            }
            if (existing is not null)
            {
                return existing.Id == input.Id && existing.Number == number && existing.IssueDate == input.IssueDate
                    ? new("found", new(true, existing)) : new("incoming_already_linked");
            }
            var document = new IncomingDocument(input.Id, number, purchaseId, supplier, name, CashAmounts.Format(cost),
                input.IssueDate, clock.UtcNow());
            await using var insert = Command(transaction, """
                INSERT INTO documents.incoming (branch_id, id, number, purchase_id, supplier_id, supplier_name, amount, issue_date, linked_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING id
                """, branch, document.Id, number, purchaseId, supplier, name, cost, input.IssueDate, document.LinkedAt);
            return await insert.ExecuteScalarAsync(cancel) is Guid
                ? new("created", new(true, document)) : new("incoming_already_linked");
        }, cancel);

    private async Task<AccountResult<T>> InBranchAsync<T>(string subject, long branch, bool manager,
        Func<NpgsqlTransaction, string, Task<AccountResult<T>>> action, CancellationToken cancel) where T : class
    {
        await using var connection = await source.OpenConnectionAsync(cancel);
        await using var transaction = await connection.BeginTransactionAsync(cancel);
        await SetSubjectAsync(transaction, subject, cancel);
        await SetBranchScopeAsync(transaction, branch, cancel);
        await using var command = Command(transaction, """
            SELECT b.slug, m.can_manage_accounts
            FROM pricing.branch_membership m JOIN pricing.branch b ON b.id = m.branch_id
            WHERE m.subject = $1 AND m.branch_id = $2
            """, subject, branch);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        if (!await reader.ReadAsync(cancel))
        {
            return new("not_found");
        }
        var slug = reader.GetString(0);
        if (manager && !reader.GetBoolean(1))
        {
            return new("forbidden");
        }
        await reader.DisposeAsync();

        var result = await action(transaction, slug);
        if (result.Status is "created" or "saved")
        {
            await transaction.CommitAsync(cancel);
        }
        return result;
    }

    private static Task LockAsync(NpgsqlTransaction transaction, string key, CancellationToken cancel) =>
        ExecuteAsync(transaction, cancel, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", key);

    private static NpgsqlParameter OptionalText(string? text) =>
        new() { NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Text, Value = (object?)text ?? DBNull.Value };

    private static async Task<DocumentSettings> ReadSettingsAsync(NpgsqlTransaction transaction, long branch, string slug,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT settings::text FROM documents.branch_settings WHERE branch_id = $1
            """, branch);
        return await command.ExecuteScalarAsync(cancel) is string settings
            ? JsonSerializer.Deserialize<DocumentSettings>(settings, Json)!
            : new(new(slug, null, null, "80mm", 12), null);
    }

    private static async Task<BillingParty> ReadCustomerAsync(NpgsqlTransaction transaction, long branch, Guid id,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT profile::text FROM documents.customer_profile WHERE branch_id = $1 AND party_id = $2
            """, branch, id);
        return await command.ExecuteScalarAsync(cancel) is string profile
            ? JsonSerializer.Deserialize<BillingParty>(profile, Json)! : BillingParty.Individual;
    }

    private static async Task<Guid?> SaleCustomerIdAsync(NpgsqlTransaction transaction, long branch, Guid id,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, "SELECT customer_id FROM sales.sale WHERE branch_id = $1 AND id = $2", branch, id);
        return await command.ExecuteScalarAsync(cancel) is Guid customer ? customer : null;
    }

    private static async Task<OutgoingDocument?> ReadOutgoingAsync(NpgsqlTransaction transaction, long branch, Guid id,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT id, kind, state, snapshot::text, created_at, updated_at, provider_number, error_code, refund_id
            FROM documents.outgoing WHERE branch_id = $1 AND sale_id = $2
            """, branch, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel)
            ? new(reader.GetGuid(0), id, reader.GetString(1), reader.GetString(2),
                JsonSerializer.Deserialize<InvoiceSnapshot>(reader.GetString(3), Json)!,
                reader.GetFieldValue<DateTimeOffset>(4), reader.GetFieldValue<DateTimeOffset>(5),
                Text(reader, 6), Text(reader, 7), reader.IsDBNull(8) ? null : reader.GetGuid(8))
            : null;
    }

    private static async Task<IncomingDocument?> ReadIncomingAsync(NpgsqlTransaction transaction, long branch, Guid purchaseId,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT id, number, supplier_id, supplier_name, amount, issue_date, linked_at FROM documents.incoming
            WHERE branch_id = $1 AND purchase_id = $2
            """, branch, purchaseId);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel)
            ? new(reader.GetGuid(0), reader.GetString(1), purchaseId, reader.GetGuid(2), reader.GetString(3),
                CashAmounts.Format(reader.GetDecimal(4)), reader.GetFieldValue<DateOnly>(5), reader.GetFieldValue<DateTimeOffset>(6))
            : null;
    }

    private static string? Text(NpgsqlDataReader reader, int index) => reader.IsDBNull(index) ? null : reader.GetString(index);
}
