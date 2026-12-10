using System.Globalization;
using Bilsoft.Kuyumculuk.Api.Accounts;
using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Payments;
using Bilsoft.Kuyumculuk.Api.Sales;
using Npgsql;
using static Bilsoft.Kuyumculuk.Api.DatabaseCommands;

namespace Bilsoft.Kuyumculuk.Api.Documents;

internal sealed partial class DocumentStore
{
    internal Task<AccountResult<PrintableReceipt>> ReceiptAsync(string subject, long branch, Guid id, string kind,
        CancellationToken cancel) =>
        InBranchAsync<PrintableReceipt>(subject, branch, manager: false, async (transaction, slug) =>
        {
            var receipt = kind switch
            {
                "sale" => await ReadSaleAsync(transaction, branch, id, cancel),
                "entry" => await ReadSettlementAsync(transaction, branch, id, cancel),
                _ => await ReadCustodyAsync(transaction, branch, id, kind, cancel)
            };
            if (receipt is null)
            {
                return new("not_found");
            }
            var settings = await ReadSettingsAsync(transaction, branch, slug, cancel);
            return new("found", new(settings.Receipt, receipt));
        }, cancel);

    private static async Task<ReceiptData?> ReadCustodyAsync(NpgsqlTransaction transaction, long branch, Guid id,
        string kind, CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT j.id, p.name, j.description, j.quantity, e.occurred_at, e.holder, e.note, e.actor_subject,
                   j.physical_grams, j.metal_grams, j.fineness
            FROM workshop.job_event e
            JOIN workshop.job j ON (j.branch_id, j.id) = (e.branch_id, e.job_id)
            JOIN accounts.party p ON (p.branch_id, p.id) = (j.branch_id, j.customer_id)
            WHERE e.branch_id = $1 AND e.id = $2 AND j.kind = 'custody' AND e.action = $3
            """, branch, id, kind == "custody_acceptance" ? "accepted" : "delivered");
        await using var reader = await command.ExecuteReaderAsync(cancel);
        if (!await reader.ReadAsync(cancel)) return null;

        var job = reader.GetGuid(0);
        var custody = new CustodyReceipt(reader.GetString(5), reader.GetString(6), reader.GetString(7),
            reader.IsDBNull(8) ? null : reader.GetDecimal(8).ToString("F3", CultureInfo.InvariantCulture),
            reader.IsDBNull(9) ? null : reader.GetDecimal(9).ToString("F3", CultureInfo.InvariantCulture),
            reader.IsDBNull(10) ? null : reader.GetInt16(10));
        return new(kind, id, job, reader.GetFieldValue<DateTimeOffset>(4), reader.GetString(1), "0.00", "TRY",
            [new(reader.GetString(2), job.ToString(), reader.GetInt32(3).ToString(CultureInfo.InvariantCulture), "EA", "0.00")],
            [], Custody: custody);
    }

    private static async Task<ReceiptData?> ReadSaleAsync(NpgsqlTransaction transaction, long branch, Guid id,
        CancellationToken cancel)
    {
        var sale = await SaleStore.ReadReceiptAsync(transaction, branch, id, cancel);
        if (sale is null)
        {
            return null;
        }
        await using var command = Command(transaction, """
            SELECT a.name, r.id, e.amount
            FROM sales.sale s
            LEFT JOIN accounts.party a ON (a.branch_id, a.id) = (s.branch_id, s.customer_id)
            LEFT JOIN sales.refund r ON (r.branch_id, r.sale_id) = (s.branch_id, s.id)
            LEFT JOIN accounts.entry e ON (e.branch_id, e.id) = (s.branch_id, s.id) AND e.kind = 'sale'
            WHERE s.branch_id = $1 AND s.id = $2
            """, branch, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        await reader.ReadAsync(cancel);
        var payments = sale.Payments ?? [];
        if (sale.Payments is null && sale.CashAmount != "0.00")
        {
            payments.Add(new(null, "cash", "TRY", sale.CashAmount, sale.CashAmount));
        }
        if (!reader.IsDBNull(2))
        {
            var due = CashAmounts.Format(reader.GetDecimal(2));
            payments.Add(new(null, "credit", "TRY", due, due));
        }
        var items = sale.Lines.Select(line => new ReceiptItem(line.ProductName, line.Barcode, "1", "EA", line.Amount)).ToList();
        return new("sale", id, id, sale.OccurredAt, Text(reader, 0), sale.Amount, "TRY", items, payments,
            RefundId: reader.IsDBNull(1) ? null : reader.GetGuid(1));
    }

    private static async Task<ReceiptData?> ReadSettlementAsync(NpgsqlTransaction transaction, long branch, Guid id,
        CancellationToken cancel)
    {
        await using var command = Command(transaction, """
            SELECT e.kind, e.unit, e.amount, e.occurred_at, a.name, COALESCE(e.purchase_id, e.sale_id, f.source_id),
                   e.purchase_id, e.sale_id, f.amount_try, f.rate, f.lot_id,
                   COALESCE(p.cost, origin.amount, CASE WHEN e.sale_id IS NOT NULL THEN (
                       SELECT sum(l.amount) FROM sales.sale_line l WHERE (l.branch_id, l.sale_id) = (e.branch_id, e.sale_id)
                   ) END),
                   (SELECT sum(CASE WHEN x.is_debit THEN x.amount ELSE -x.amount END)
                    FROM accounts.entry x
                    LEFT JOIN accounts.fine_settlement fx ON (fx.branch_id, fx.id) = (x.branch_id, x.fine_settlement_id)
                    WHERE x.branch_id = e.branch_id AND x.party_id = e.party_id AND x.unit = e.unit AND x.sequence <= e.sequence
                      AND (x.purchase_id = e.purchase_id OR x.sale_id = e.sale_id OR x.id = f.source_id OR fx.source_id = f.source_id))
            FROM accounts.entry e
            JOIN accounts.party a ON (a.branch_id, a.id) = (e.branch_id, e.party_id)
            LEFT JOIN accounts.purchase p ON (p.branch_id, p.id) = (e.branch_id, e.purchase_id)
            LEFT JOIN accounts.fine_settlement f ON (f.branch_id, f.id) = (e.branch_id, e.fine_settlement_id)
            LEFT JOIN accounts.entry origin ON (origin.branch_id, origin.id) = (f.branch_id, f.source_id)
            WHERE e.branch_id = $1 AND e.id = $2 AND e.kind IN ('settlement', 'fine_settlement')
            """, branch, id);
        await using var reader = await command.ExecuteReaderAsync(cancel);
        if (!await reader.ReadAsync(cancel))
        {
            return null;
        }
        var kind = reader.GetString(0);
        var unit = reader.GetString(1);
        var amount = Format(unit, reader.GetDecimal(2));
        var occurredAt = reader.GetFieldValue<DateTimeOffset>(3);
        var party = reader.GetString(4);
        var debt = reader.GetGuid(5);
        var isPurchase = !reader.IsDBNull(6);
        var isSale = !reader.IsDBNull(7);
        if (kind == "settlement")
        {
            kind = isSale ? "collection" : "supplier_payment";
        }
        var amountTry = reader.IsDBNull(8) ? null : CashAmounts.Format(reader.GetDecimal(8));
        var rate = reader.IsDBNull(9) ? null : CashAmounts.Format(reader.GetDecimal(9));
        var lot = reader.IsDBNull(10) ? null : reader.GetGuid(10).ToString();
        var sourceTotal = reader.IsDBNull(11) ? null : Format(unit, reader.GetDecimal(11));
        var balance = reader.IsDBNull(12) ? null : Format(unit, reader.GetDecimal(12));
        await reader.DisposeAsync();

        List<ReceiptItem> items = [];
        if (isPurchase)
        {
            await using var lines = Command(transaction, """
                SELECT product.name, piece.barcode, line.physical_grams, line.cost
                FROM accounts.purchase_document_line line
                JOIN inventory.product product ON (product.branch_id, product.id) = (line.branch_id, line.product_id)
                JOIN inventory.piece piece ON (piece.branch_id, piece.id) = (line.branch_id, line.piece_id)
                WHERE line.branch_id = $1 AND line.document_id = $2 ORDER BY line.position
                """, branch, debt);
            await using var rows = await lines.ExecuteReaderAsync(cancel);
            while (await rows.ReadAsync(cancel))
            {
                items.Add(new(rows.GetString(0), rows.GetString(1), rows.GetDecimal(2).ToString("0.000", CultureInfo.InvariantCulture),
                    "GRAM", CashAmounts.Format(rows.GetDecimal(3))));
            }
        }
        if (isSale && await ReadSaleAsync(transaction, branch, debt, cancel) is { } sale)
        {
            items = sale.Items;
        }

        List<PaymentLine> payments = kind == "fine_settlement"
            ? [new(null, lot is null ? "cash" : "gold", lot is null ? "TRY" : unit, amountTry ?? amount,
                amountTry ?? "0.00", rate, RateSource: lot)]
            : [new(null, "cash", unit, amount, amount)];
        return new(kind, id, debt, occurredAt, party, amount, unit, items, payments, sourceTotal, balance);
    }

    private static string Format(string unit, decimal amount) => unit == "TRY" ? CashAmounts.Format(amount) :
        amount.ToString("0.000000", CultureInfo.InvariantCulture);
}
