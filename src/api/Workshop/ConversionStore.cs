using Bilsoft.Kuyumculuk.Api.Accounts;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Gold;
using Bilsoft.Kuyumculuk.Api.Inventory;
using Npgsql;
using NpgsqlTypes;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Workshop;

internal sealed partial class WorkshopStore
{
    public Task<AccountResult<Conversion>> DispatchAsync(string subject, long branch, Guid lotId, Dispatch input, CancellationToken cancel) =>
        InBranchAsync<Conversion>(subject, branch, p => p.CanConvert, async (transaction, _) =>
        {
            var hash = Hash(input);
            await using (var command = Command(transaction, """
                SELECT id, id = $3 AND lot_id = $2 AND input_hash = $4 AND actor_subject = $5
                FROM workshop.conversion WHERE branch_id = $1 AND (lot_id = $2 OR id = $3)
                ORDER BY (id = $3) DESC LIMIT 1
                """, branch, lotId, input.RequestId, hash, subject))
            await using (var reader = await command.ExecuteReaderAsync(cancel))
            {
                if (await reader.ReadAsync(cancel))
                {
                    var id = reader.GetGuid(0);
                    if (!reader.GetBoolean(1)) return new("conversion_exists");
                    await reader.DisposeAsync();
                    return new("replayed", await ReadConversionAsync(transaction, branch, id, cancel));
                }
            }

            var lot = await GoldStore.FindWorkshopLotAsync(transaction, branch, lotId, cancel);
            if (lot is null) return new("not_found");

            var fine = input.MetalGrams * lot.Value.Fineness / 1000;
            if (fine > lot.Value.Remaining) return new("insufficient_gold");

            var now = clock.UtcNow();
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO gold.movement (branch_id, id, receipt_id, kind, fine_grams, reason, actor_subject, occurred_at)
                VALUES ($1,$2,$3,'conversion_out',$4,$5,$6,$7)
                """, branch, input.RequestId, lotId, fine, input.Destination == "melting" ? "Eritmeye gönderim" : "Atölyeye gönderim",
                subject, now);
            await ExecuteAsync(transaction, cancel, """
                INSERT INTO workshop.conversion (branch_id, id, lot_id, destination, metal_grams, fine_grams, holder,
                    note, input_hash, actor_subject, occurred_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                """, branch, input.RequestId, lotId, input.Destination, input.MetalGrams, fine, input.Holder, input.Note, hash, subject, now);
            return new("created", await ReadConversionAsync(transaction, branch, input.RequestId, cancel));
        }, cancel);

    public Task<AccountResult<Conversion>> ReceiveAsync(string subject, long branch, Guid id, ReceiveConversion input, CancellationToken cancel) =>
        InBranchAsync<Conversion>(subject, branch, p => p.CanConvert, async (transaction, _) =>
        {
            var conversion = await ReadConversionAsync(transaction, branch, id, cancel);
            if (conversion is null) return new("not_found");

            var hash = Hash(input);
            await using (var command = Command(transaction, """
                SELECT id = $3 AND conversion_id = $2 AND input_hash = $4 AND actor_subject = $5
                FROM workshop.conversion_return WHERE branch_id = $1 AND (conversion_id = $2 OR id = $3)
                ORDER BY (id = $3) DESC LIMIT 1
                """, branch, id, input.RequestId, hash, subject))
            {
                if (await command.ExecuteScalarAsync(cancel) is bool same)
                    return same ? new("replayed", conversion) : new("conversion_returned");
            }

            var now = clock.UtcNow();
            List<ReceivedStock> pieces = [];
            decimal returned = 0;
            foreach (var piece in input.Pieces)
            {
                var stock = await InventoryStore.ReceiveInTransactionAsync(transaction, subject, branch,
                    new(piece.ProductId, Guid.NewGuid(), piece.PhysicalGrams, piece.MetalGrams), now, cancel);
                if (stock.Status != "created" || stock.Value is null) return new(stock.Status);
                pieces.Add(stock.Value);
                returned += piece.MetalGrams * stock.Value.Piece.Fineness / 1000;
            }

            var sent = decimal.Parse(conversion.SentFineGrams, System.Globalization.CultureInfo.InvariantCulture);
            if (returned + input.LossFineGrams != sent) return new("gold_not_reconciled");

            await ExecuteAsync(transaction, cancel, """
                INSERT INTO workshop.conversion_return (branch_id, conversion_id, id, sent_fine_grams, returned_fine_grams,
                    loss_fine_grams, loss_reason, labor_try, note, input_hash, actor_subject, occurred_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
                """, branch, id, input.RequestId, sent, returned, input.LossFineGrams, Optional(NpgsqlDbType.Text, input.LossReason),
                input.Labor, input.Note, hash, subject, now);
            foreach (var piece in pieces)
            {
                await ExecuteAsync(transaction, cancel, """
                    INSERT INTO workshop.conversion_piece (branch_id, return_id, piece_id) VALUES ($1,$2,$3)
                    """, branch, input.RequestId, piece.Id);
            }
            return new("created", await ReadConversionAsync(transaction, branch, id, cancel));
        }, cancel);

    private static async Task<Conversion?> ReadConversionAsync(NpgsqlTransaction transaction, long branch, Guid id, CancellationToken cancel) =>
        (await ReadConversionsAsync(transaction, branch, id, cancel)).SingleOrDefault();

    private static async Task<List<Conversion>> ReadConversionsAsync(NpgsqlTransaction transaction, long branch, Guid? id,
        CancellationToken cancel)
    {
        List<Conversion> conversions = [];
        var returns = new Dictionary<Guid, ConversionReturn>();
        await using (var command = Command(transaction, $"""
            SELECT c.id, c.lot_id, c.destination, c.metal_grams, c.fine_grams, c.holder, c.note, c.actor_subject,
                   c.occurred_at, r.fine_grams - spent.amount, x.id, x.returned_fine_grams, x.loss_fine_grams,
                   x.loss_reason, x.labor_try, x.note, x.actor_subject, x.occurred_at
            FROM workshop.conversion c JOIN gold.receipt r ON (r.branch_id, r.id) = (c.branch_id, c.lot_id)
            CROSS JOIN LATERAL ({GoldStore.LotExits}) spent
            LEFT JOIN workshop.conversion_return x ON (x.branch_id, x.conversion_id) = (c.branch_id, c.id)
            WHERE c.branch_id = $1 AND ($2 IS NULL OR c.id = $2) ORDER BY c.occurred_at DESC, c.id
            """, branch, OptionalId(id)))
        await using (var reader = await command.ExecuteReaderAsync(cancel))
        {
            while (await reader.ReadAsync(cancel))
            {
                var conversionId = reader.GetGuid(0);
                var fine = reader.GetDecimal(4);
                var dispatch = new JobEvent(conversionId, "sent", reader.GetString(5), reader.GetString(6),
                    reader.GetString(7), reader.GetFieldValue<DateTimeOffset>(8));
                ConversionReturn? returned = null;
                if (!reader.IsDBNull(10))
                {
                    var returnId = reader.GetGuid(10);
                    var entry = new JobEvent(returnId, "returned", null, reader.GetString(15), reader.GetString(16),
                        reader.GetFieldValue<DateTimeOffset>(17));
                    returned = new(entry, CashAmounts.Format(reader.GetDecimal(14)), GoldWeighing.Fine(reader.GetDecimal(11)),
                        GoldWeighing.Fine(reader.GetDecimal(12)), Text(reader, 13), []);
                    returns.Add(returnId, returned);
                }
                conversions.Add(new(conversionId, reader.GetGuid(1), reader.GetString(2), returned is null ? "sent" : "returned",
                    Grams(reader.GetDecimal(3)), GoldWeighing.Fine(fine), GoldWeighing.Fine(reader.GetDecimal(9)),
                    GoldWeighing.Fine(returned is null ? fine : 0), dispatch, returned));
            }
        }
        if (returns.Count == 0) return conversions;

        await using var pieces = Command(transaction, """
            SELECT l.return_id, i.barcode, p.name, i.physical_grams, i.metal_grams, i.fineness, i.fine_grams
            FROM workshop.conversion_piece l
            JOIN inventory.piece i ON (i.branch_id, i.id) = (l.branch_id, l.piece_id)
            JOIN inventory.product p ON (p.branch_id, p.id) = (i.branch_id, i.product_id)
            WHERE l.branch_id = $1 AND l.return_id = ANY($2) ORDER BY i.id
            """, branch, returns.Keys.ToArray());
        await using var rows = await pieces.ExecuteReaderAsync(cancel);
        while (await rows.ReadAsync(cancel))
        {
            returns[rows.GetGuid(0)].Pieces.Add(new(rows.GetString(1), rows.GetString(2), Grams(rows.GetDecimal(3)),
                Grams(rows.GetDecimal(4)), rows.GetInt16(5), GoldWeighing.Fine(rows.GetDecimal(6))));
        }
        return conversions;
    }
}
