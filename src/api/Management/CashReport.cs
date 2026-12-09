using Bilsoft.Kuyumculuk.Api.Cash;
using Bilsoft.Kuyumculuk.Api.Payments;
using Npgsql;

namespace Bilsoft.Kuyumculuk.Api.Management;

internal sealed partial class StoreDayStore
{
    private const string SignedGold = "CASE WHEN kind = 'received' THEN fine_grams ELSE -fine_grams END";
    private const string CustodyActivity = $"""
        SELECT unit, {PaymentStore.SignedCurrency} AS change, occurred_at
        FROM cash.fx_movement WHERE branch_id = $1
        UNION ALL
        SELECT 'FINE_GRAM', {SignedGold}, occurred_at FROM gold.movement WHERE branch_id = $1
        """;

    private static async Task<CustodyBalance> ReadCustodyAsync(NpgsqlTransaction transaction, long branchId,
        CancellationToken cancel)
    {
        var rows = await ReadRowsAsync(transaction, cancel, "WITH custody AS (" + CustodyActivity + """

            )
            SELECT COALESCE(sum(change) FILTER (WHERE unit = 'USD'), 0),
                   COALESCE(sum(change) FILTER (WHERE unit = 'EUR'), 0),
                   COALESCE(sum(change) FILTER (WHERE unit = 'FINE_GRAM'), 0)
            FROM custody
            """, reader => new CustodyBalance(Money(reader, 0), Money(reader, 1), Grams(reader, 2, "F6")), branchId);
        return rows[0];
    }

    private static async Task<CashReport> ReadCashAsync(NpgsqlTransaction transaction, long branchId,
        ReportRequest request, CancellationToken cancel, object[] values)
    {
        var days = await CashStore.ReadRangeAsync(transaction, branchId, request.From, request.To, cancel);
        var history = await ReadRowsAsync(transaction, cancel, """
            SELECT r.sequence, r.closed_at, r.closed_by, r.counted_amount, r.expected_amount, r.card_amount,
                   r.reopened_at, r.reopened_by, r.day_id
            FROM cash.register_reopening r
            JOIN cash.register_day d ON (d.branch_id, d.id) = (r.branch_id, r.day_id)
            WHERE r.branch_id = $1 AND d.business_date BETWEEN $2 AND $3
            ORDER BY r.sequence DESC
            """, reader => (Day: reader.GetGuid(8), Closure: CashStore.ReadReopening(reader)), values);
        var byDay = history.ToLookup(row => row.Day, row => row.Closure);
        var balances = await ReadRowsAsync(transaction, cancel, Bounds + ", custody AS (" + CustodyActivity + """

            )
            SELECT units.unit,
                   COALESCE(sum(change) FILTER (WHERE occurred_at < b.starts_at), 0),
                   COALESCE(sum(change) FILTER (WHERE occurred_at >= b.starts_at), 0),
                   COALESCE(sum(change), 0)
            FROM (VALUES ('USD', 1), ('EUR', 2), ('FINE_GRAM', 3)) units(unit, position)
            CROSS JOIN bounds b
            LEFT JOIN custody c ON c.unit = units.unit AND c.occurred_at < b.ends_at
            GROUP BY units.unit, units.position ORDER BY units.position
            """, reader =>
            {
                var unit = reader.GetString(0);
                return new UnitBalance(unit, Quantity(reader, 1, unit), Quantity(reader, 2, unit), Quantity(reader, 3, unit));
            }, values);
        var rows = await ReadRowsAsync(transaction, cancel, Bounds + $"""

            , movements AS (
                SELECT m.kind, CASE WHEN m.kind IN ('card_in', 'sale_card', 'refund_card') THEN 'POS' ELSE 'TRY' END AS unit,
                       m.id, m.day_id, p.sale_id, m.reason AS label, ({CashStore.SignedCash}) + ({CashStore.SignedCard}) AS change,
                       f.amount_try, f.rate, f.rate_source, m.occurred_at, p.commission, p.installments
                FROM cash.movement m
                JOIN bounds b ON m.branch_id = b.branch_id
                LEFT JOIN LATERAL (
                    SELECT (array_agg(p.sale_id ORDER BY p.position))[1] AS sale_id, sum(p.commission) AS commission,
                           array_agg(DISTINCT p.installments ORDER BY p.installments)
                               FILTER (WHERE p.installments IS NOT NULL) AS installments
                    FROM sales.payment p WHERE (p.branch_id, p.cash_movement_id) = (m.branch_id, m.id)
                ) p ON true
                LEFT JOIN accounts.fine_settlement f ON (f.branch_id, f.cash_movement_id) = (m.branch_id, m.id)
                WHERE m.occurred_at >= b.starts_at AND m.occurred_at < b.ends_at
                UNION ALL
                SELECT 'fx_' || m.kind, m.unit, m.id, m.day_id, m.sale_id, '',
                       {PaymentStore.SignedCurrency}, m.amount_try, m.rate, m.rate_source, m.occurred_at, NULL, NULL
                FROM cash.fx_movement m JOIN bounds b ON m.branch_id = b.branch_id
                WHERE m.occurred_at >= b.starts_at AND m.occurred_at < b.ends_at
                UNION ALL
                SELECT 'gold_' || m.kind, 'FINE_GRAM', m.id, NULL, NULL, m.reason, CASE WHEN m.kind = 'received' THEN m.fine_grams ELSE -m.fine_grams END,
                       CASE WHEN m.kind = 'received' THEN r.agreed_amount END, NULL, NULL, m.occurred_at, NULL, NULL
                FROM gold.movement m JOIN bounds b ON m.branch_id = b.branch_id
                JOIN gold.receipt r ON (r.branch_id, r.id) = (m.branch_id, m.receipt_id)
                WHERE m.occurred_at >= b.starts_at AND m.occurred_at < b.ends_at
            )
            SELECT * FROM movements ORDER BY occurred_at DESC, unit, id
            """, reader =>
            {
                var unit = reader.GetString(1);
                return new PaymentMovement(reader.GetString(0), unit, reader.GetGuid(2), Id(reader, 3), Id(reader, 4),
                    reader.GetString(5), Quantity(reader, 6, unit), OptionalMoney(reader, 7), OptionalMoney(reader, 8),
                    OptionalText(reader, 9), Timestamp(reader, 10), OptionalMoney(reader, 11),
                    reader.IsDBNull(12) ? [] : reader.GetFieldValue<short[]>(12));
            }, values);
        var cashChange = SumChange("TRY");
        var posChange = SumChange("POS");
        return new(days.Select(day => new CashReportDay(day, byDay[day.Id].ToList())).ToList(), rows, balances,
            CashAmounts.Format(cashChange), CashAmounts.Format(posChange));

        decimal SumChange(string unit) => rows.Where(row => row.Unit == unit)
            .Sum(row => decimal.Parse(row.Change, System.Globalization.CultureInfo.InvariantCulture));
    }
}
