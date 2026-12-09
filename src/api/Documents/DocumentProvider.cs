using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Documents;

// Null from Find means a definitive absence. An indeterminate lookup must throw TimeoutException.
internal interface IDocumentProvider
{
    Task<ProviderDocument?> FindAsync(ProviderRequest request, CancellationToken cancel);
    Task<ProviderDocument> SendAsync(ProviderRequest request, CancellationToken cancel);
    Task<ProviderDocument> CloseAsync(ProviderRequest request, string state, CancellationToken cancel);
}

internal sealed record ProviderRequest(NpgsqlTransaction Transaction, long BranchId, OutgoingDocument Document);
internal sealed record ProviderDocument(string State, string? Number, string? Error = null);

internal sealed class SyntheticDocumentProvider(string? scenario) : IDocumentProvider
{
    public async Task<ProviderDocument?> FindAsync(ProviderRequest request, CancellationToken cancel)
    {
        await using var command = Command(request.Transaction, """
            SELECT state, number FROM documents.synthetic_delivery WHERE branch_id = $1 AND id = $2
            """, request.BranchId, request.Document.Id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        return await reader.ReadAsync(cancel) ? new(reader.GetString(0), reader.GetString(1)) : null;
    }

    public async Task<ProviderDocument> SendAsync(ProviderRequest request, CancellationToken cancel)
    {
        var document = request.Document;
        if (scenario == "reject-first" && document.State == "draft")
        {
            return new("failed", null, "test_rejected");
        }
        var number = $"TEST-{document.Id:N}";
        await ExecuteAsync(request.Transaction, cancel, """
            INSERT INTO documents.synthetic_delivery (branch_id, id, number, state) VALUES ($1, $2, $3, 'sent')
            ON CONFLICT (branch_id, id) DO NOTHING
            """, request.BranchId, document.Id, number);
        if (scenario == "timeout-after-send" && document.State == "draft")
        {
            throw new TimeoutException();
        }
        return (await FindAsync(request, cancel))!;
    }

    public async Task<ProviderDocument> CloseAsync(ProviderRequest request, string state, CancellationToken cancel)
    {
        await ExecuteAsync(request.Transaction, cancel, """
            UPDATE documents.synthetic_delivery SET state = $3 WHERE branch_id = $1 AND id = $2 AND state = 'sent'
            """, request.BranchId, request.Document.Id, state);
        return (await FindAsync(request, cancel)) ?? new("failed", null, "provider_document_missing");
    }
}

internal sealed record DocumentProviderOptions(IDocumentProvider? Provider);
