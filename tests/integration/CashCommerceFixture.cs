using System.Globalization;
using Bilsoft.Kuyumculuk.Api;
using Bilsoft.Kuyumculuk.Api.Cash;
using Npgsql;
using static Bilsoft.Kuyumculuk.PriceTests.PriceTestRunner;

namespace Bilsoft.Kuyumculuk.PriceTests;

internal sealed class CashFixtureClock(string path) : TimeProvider
{
    public override DateTimeOffset GetUtcNow()
    {
        var value = File.ReadAllText(path);
        return value == "system"
            ? TimeProvider.System.GetUtcNow()
            : DateTimeOffset.Parse(value, CultureInfo.InvariantCulture).ToUniversalTime();
    }
}

internal static class CashCommerceFixture
{
    public static async Task RunAsync()
    {
        const long branch = 1;
        const string manager = "fixture-a";
        var connectionString = Environment.GetEnvironmentVariable("ConnectionStrings__Pricing") ??
            throw new InvalidOperationException("Pricing fixture connection missing.");
        await using var source = NpgsqlDataSource.Create(connectionString);
        var store = new CashStore(source, new CashClock(TimeProvider.System));
        await using var connection = await source.OpenConnectionAsync();
        var sale = new CommerceCashInput(Guid.NewGuid(), CommerceCashKind.SaleCash, 1250m, "order-cash-fixture");
        var card = new CommerceCashInput(Guid.NewGuid(), CommerceCashKind.SaleCard, 300m, "order-cash-fixture");
        var refund = new CommerceCashInput(Guid.NewGuid(), CommerceCashKind.RefundCash, 100m, "refund-cash-fixture");
        var cardRefund = new CommerceCashInput(Guid.NewGuid(), CommerceCashKind.RefundCard, 25m, "refund-cash-fixture");

        await using (var transaction = await connection.BeginTransactionAsync())
        {
            await SaveCallerRowAsync(transaction, "rolled-back");
            var result = await store.AppendCommerceMovementAsync(transaction, manager, branch, sale, default);
            Equal("created", result.Status, "Satış hareketi çağıranın işleminde oluşturuldu");
            Equal("1250.00", result.Value?.Amount, "Nakit satış tutarı");
            await transaction.RollbackAsync();
        }

        await using (var transaction = await connection.BeginTransactionAsync())
        {
            await SaveCallerRowAsync(transaction, "committed-sale");
            Equal("created", (await store.AppendCommerceMovementAsync(transaction, manager, branch, sale, default)).Status,
                "Geri alınan satış hareketi yeniden yazılabildi");
            Equal("created", (await store.AppendCommerceMovementAsync(transaction, manager, branch, card, default)).Status,
                "Aynı satışın kart tahsilatı aynı işlemde yazıldı");
            await transaction.CommitAsync();
        }

        await using (var transaction = await connection.BeginTransactionAsync())
        {
            await SaveCallerRowAsync(transaction, "committed-refund");
            Equal("forbidden", (await store.AppendCommerceMovementAsync(transaction, "fixture-cashier", branch, refund, default)).Status,
                "Kasiyer ticari iade izni alamadı");
            Equal("created", (await store.AppendCommerceMovementAsync(transaction, manager, branch, refund, default)).Status,
                "Nakit iade çağıranın işleminde oluşturuldu");
            Equal("created", (await store.AppendCommerceMovementAsync(transaction, manager, branch, cardRefund, default)).Status,
                "Kart iadesi çağıranın işleminde oluşturuldu");
            await transaction.CommitAsync();
        }

        await using (var transaction = await connection.BeginTransactionAsync())
        {
            Equal("movement_conflict", (await store.AppendCommerceMovementAsync(transaction, manager, branch,
                sale with { Id = Guid.NewGuid() }, default)).Status, "Aynı işlem referansı iki kez yazılmadı");
            await transaction.RollbackAsync();
        }
    }

    private static Task SaveCallerRowAsync(NpgsqlTransaction transaction, string label) =>
        DatabaseCommands.ExecuteAsync(transaction, default, "INSERT INTO cash.fixture_sale (label) VALUES ($1)", label);
}
