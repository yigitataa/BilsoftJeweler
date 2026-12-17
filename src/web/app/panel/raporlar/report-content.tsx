import Link from "next/link";
import type { ReactNode } from "react";
import { decimalText } from "../decimal-text";
import panel from "../panel.module.css";
import { accountLink, cashLink, countLink, currencyLink, goldLink, purchaseLink, saleLink, stockLink, transferLink } from "../record-links";
import metrics from "../store-day.module.css";
import type { Accounts, Activity, Cash, Purchases, Report, Sales, Stock, Total } from "./report-models";
import styles from "./reports.module.css";

export const dateText = (value: string) => value.split("-").reverse().join(".");
const businessTime = new Intl.DateTimeFormat("tr-TR", {
  timeZone: "Europe/Istanbul", dateStyle: "short", timeStyle: "short",
});
const money = (value: string) => decimalText(value, "TL");
const unitText = (unit: string) => ({ TRY: "TL", POS: "TL", FINE_GRAM: "has g" }[unit] ?? unit);
const amount = (value: string, unit: string) => decimalText(value, unitText(unit));
const unitLabel = (unit: string) => ({ TRY: "TL fiziksel nakit", POS: "POS", FINE_GRAM: "Has gram" }[unit] ?? unit);

export const activityLabels = {
  purchase: "Tedarikçi alımı", sale: "Satış", refund: "Tam iade", supplier_return: "Tedarikçiye iade",
};
const stockLabels: Record<string, string> = {
  count_out: "Sayım farkı çıkışı", count_in: "Sayım farkı girişi", transfer_out: "Transfer çıkışı", transfer_in: "Transfer girişi",
  received: "Stok girişi", sold: "Satış çıkışı", returned: "Satış iadesi girişi", supplier_returned: "Tedarikçiye iade çıkışı",
};
const cashLabels: Record<string, string> = {
  cash_in: "Nakit girişi", cash_out: "Nakit çıkışı", expense: "Gider", card_in: "Kart/POS tahsilatı",
  sale_cash: "Nakit satış", refund_cash: "Nakit iade", sale_card: "Kartla satış", refund_card: "Kart iadesi",
  repair_fee: "Tamir tahsilatı", order_deposit: "Özel sipariş kaporası",
  order_balance: "Özel sipariş kalan tahsilatı", order_deposit_refund: "Kapora iadesi",
  purchase_cash: "Peşin tedarikçi alımı", supplier_payment: "Tedarikçi ödemesi", customer_collection: "Müşteri tahsilatı",
  fx_buy: "Döviz alış", fx_sell: "Döviz satış", fx_sale: "Satışta döviz tahsilatı", fx_refund: "Satışta döviz iadesi",
  fine_payment: "Has gram borcu TL ödemesi", gold_purchase: "Hurda altın alımı",
  exchange_cash_in: "Takas farkı tahsilatı", exchange_cash_out: "Takas farkı ödemesi",
  exchange_reverse_in: "Takas iadesi nakit girişi", exchange_reverse_out: "Takas iadesi nakit çıkışı",
  gold_received: "Altın girişi", gold_withdrawn: "Altın çıkışı", gold_reversed: "Takas iadesi altın çıkışı",
  gold_conversion_out: "Dönüşüm için hurda çıkışı",
  gold_supplier_payment: "Has gram borcuna altın çıkışı",
};
const accountLabels: Record<string, string> = {
  opening: "Açılış bakiyesi", purchase: "Vadeli alış", sale: "Vadeli satış", refund: "Satış iadesi",
  supplier_return: "Tedarikçiye iade", fine_settlement: "Has gram borcu kapama",
};

const sourceSale = (branch: string, id: string, isExchange: boolean) => isExchange ? goldLink(branch, id) : saleLink(branch, id);

function Stamp({ value }: { value: string }) {
  return <time dateTime={value}>{businessTime.format(new Date(value))}</time>;
}

function Source({ href, children }: { href: string; children: ReactNode }) {
  return <Link className={panel.recordLink} href={href}>{children}</Link>;
}

function Table({ title, headers, rows, empty }: {
  title: string; headers: string[]; rows: { id: string; cells: ReactNode[] }[]; empty?: string;
}) {
  const numeric = (index: number) => /^(TL|POS|USD|EUR|Has gram|Borç|Alacak|Kalan|Açılış|Beklenen|Sayılan|Fark|Tutar|Maliyet|Nakit|Fiziksel gram|Metal gram)(?:$|[ (])/.test(headers[index] ?? "");
  return <section className={panel.surface}>
    <header className={panel.sectionBar}><h3>{title}</h3></header>
    {rows.length ? <div className={`${panel.tableArea} ${styles.tableScroll}`} role="region" aria-label={title} tabIndex={0}>
      <table className={panel.table} aria-label={title}>
        <thead><tr>{headers.map((header, index) => <th scope="col" key={header} className={numeric(index) ? panel.numeric : undefined}>{header}</th>)}</tr></thead>
        <tbody>{rows.map(({ id, cells }) => <tr key={id}>
          {cells.map((cell, index) => index === 0 ? <th scope="row" key={index}>{cell}</th> : <td key={index} className={numeric(index) ? panel.numeric : undefined}>{cell}</td>)}
        </tr>)}</tbody>
      </table>
    </div> : <p role="status" className={styles.message}>{empty ?? "Seçilen dönemde kayıt bulunamadı."}</p>}
  </section>;
}

function Metrics({ label, items }: { label: string; items: { label: string; value: ReactNode; detail?: string }[] }) {
  return <dl className={`${metrics.metrics} ${styles.metrics}`} aria-label={label}>{items.map((item) =>
    <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd>{item.detail && <small>{item.detail}</small>}</div>)}</dl>;
}

function commercialTotal(label: string, total: Total) {
  return { label, value: money(total.amount), detail: `${total.count} işlem · ${total.lineCount} satır` };
}

function ActivityTable({ rows, branch, title }: { rows: Activity[]; branch: string; title: string }) {
  return <Table title={title} headers={["İşlem", "İstanbul zamanı", "Açıklama", "Satır", "Tutar", "Kaynak"]}
    rows={rows.map((row) => ({
      id: `${row.kind}/${row.id}`,
      cells: [
        row.isExchange ? (row.kind === "refund" ? "Takas iadesi" : "Takas satışı") : activityLabels[row.kind],
        <Stamp value={row.occurredAt} />, row.label, row.lineCount, money(row.amount),
        <div className={styles.links}>
          {row.supplierId ? <Source href={purchaseLink(branch, row.supplierId, row.recordId)}>Alım kaydı</Source> :
            <Source href={sourceSale(branch, row.recordId, row.isExchange)}>
              {row.kind === "refund" ? "Asıl satış" : "Satış detayı"}
            </Source>}
          {row.dayId && row.movementId && <Source href={cashLink(branch, row.dayId, row.movementId)}>Kasa hareketi</Source>}
        </div>,
      ],
    }))} />;
}

function SalesContent({ data, branch }: { data: Sales; branch: string }) {
  return <>
    <Metrics label="Satış ve iade toplamları" items={[
      commercialTotal("Brüt satış", data.sales), commercialTotal("İade", data.refunds),
      { label: "Net satış", value: money(data.netSales) },
    ]} />
    <ActivityTable rows={data.rows} branch={branch} title="Satış ve iade işlemleri" />
  </>;
}

function PurchaseContent({ data, branch }: { data: Purchases; branch: string }) {
  return <>
    <Metrics label="Tedarikçi alım toplamları" items={[
      commercialTotal("Brüt tedarikçi alımı", data.purchases), commercialTotal("Tedarikçiye iade", data.returns),
      { label: "Net tedarikçi alımı", value: money(data.netPurchases) },
    ]} />
    <ActivityTable rows={data.rows} branch={branch} title="Tedarikçi alım işlemleri" />
  </>;
}

function StockContent({ data, branch, today }: { data: Stock; branch: string; today: string }) {
  return <>
    <Metrics label={`Bugünkü satılabilir stok · ${dateText(today)}`} items={[
      { label: "Bugünkü satılabilir stok", value: `${data.current.count} parça`, detail: dateText(today) },
      { label: "Fiziksel ağırlık", value: decimalText(data.current.physicalGrams, "g") },
      { label: "Has ağırlık", value: decimalText(data.current.fineGrams, "has g") },
    ]} />
    <Table title="Seçilen dönemin stok hareketleri"
      headers={["Hareket", "İstanbul zamanı", "Ürün", "Fiziksel gram", "Has gram", "Kaynak"]}
      rows={data.movements.map((row) => ({
        id: `${row.barcode}/${row.kind}/${row.saleId ?? row.occurredAt}`,
        cells: [stockLabels[row.kind], <Stamp value={row.occurredAt} />, row.label, decimalText(row.physicalGrams, "g"),
          decimalText(row.fineGrams, "has g"), <div className={styles.links}>
            <Source href={stockLink(branch, row.barcode)}>{row.barcode}</Source>
            {row.countId && <Source href={countLink(branch, row.countId)}>Sayım kaydı</Source>}
            {row.transferId && row.transferSourceId && <Source href={transferLink(branch, row.transferSourceId, row.transferId)}>Transfer kaydı</Source>}
            {row.reason && <span>{row.reason}</span>}
            {row.saleId && <Source href={sourceSale(branch, row.saleId, row.isExchange)}>Satış kaydı</Source>}
            {row.purchaseId && row.supplierId &&
              <Source href={purchaseLink(branch, row.supplierId, row.purchaseId)}>Alım kaydı</Source>}
          </div>],
      }))} />
    <Table title="Bugün satılabilir parçalar" headers={["Barkod", "Ürün", "Fiziksel gram", "Has gram"]}
      empty="Satılabilir parça bulunamadı." rows={data.available.map((row) => ({
        id: row.barcode, cells: [<Source href={stockLink(branch, row.barcode)}>{row.barcode}</Source>, row.label,
          decimalText(row.physicalGrams, "g"), decimalText(row.fineGrams, "has g")],
      }))} />
  </>;
}

function conversion(row: { amountTry: string | null; rate: string | null; rateSource: string | null }, unit: string) {
  return row.amountTry ? <>{money(row.amountTry)}
    {row.rate && <><br />{decimalText(row.rate, `TL / ${unitText(unit)}`)}{row.rateSource && <> · {row.rateSource}</>}</>}
  </> : "—";
}

function CashContent({ data, branch }: { data: Cash; branch: string }) {
  const previous = data.days.flatMap(({ day, reopenings }) => reopenings.map((item) => ({
    id: `${day.id}/${item.sequence}`,
    cells: [dateText(day.businessDate), item.sequence, <Stamp value={item.closedAt} />, <Stamp value={item.reopenedAt} />,
      money(item.expectedCash), money(item.countedCash), money(item.difference), money(item.cardTotal),
      <Source href={cashLink(branch, day.id)}>Kasa kaydı</Source>],
  })));
  return <>
    <Metrics label="Dönemin kasa hareketleri toplamı" items={[
      { label: "TL fiziksel nakit · hareket farkı", value: money(data.cashChange) },
      { label: "POS · hareket farkı", value: money(data.posChange) },
    ]} />
    <Table title="Kasa günleri" headers={["İş günü", "Durum", "Açılış TL", "Beklenen TL", "Sayılan TL", "Fark", "POS", "Kaynak"]}
      rows={data.days.map(({ day }) => ({
        id: day.id, cells: [dateText(day.businessDate), day.isOpen ? day.reopenCount ? "Yeniden açık" : "Açık" : "Kapalı",
          money(day.openingAmount), money(day.expectedCash), day.countedCash ? money(day.countedCash) : "—",
          day.difference ? money(day.difference) : "—", money(day.cardTotal), <Source href={cashLink(branch, day.id)}>Kasa kaydı</Source>],
      }))} />
    {previous.length > 0 && <Table title="Önceki kapanışlar"
      headers={["İş günü", "Sıra", "Kapanış", "Yeniden açılış", "Beklenen TL", "Sayılan TL", "Fark", "POS", "Kaynak"]}
      rows={previous} />}
    <Table title="Döviz ve altın bakiyeleri" headers={["Birim", "Dönem başı", "Dönem hareketi", "Dönem sonu"]}
      rows={data.balances.map((row) => ({ id: row.unit, cells: [unitLabel(row.unit), amount(row.opening, row.unit),
        amount(row.change, row.unit), amount(row.closing, row.unit)] }))} />
    <Table title="Kasa ve ödeme hareketleri" headers={["Hareket", "İstanbul zamanı", "Birim", "Değişim", "Kayıtlı TL karşılığı", "Kaynak"]}
      rows={data.movements.map((row) => {
        const href = row.unit === "FINE_GRAM" ? goldLink(branch, row.id) :
          row.unit === "USD" || row.unit === "EUR" ? currencyLink(branch, row.id) :
          row.dayId ? cashLink(branch, row.dayId, row.id) : undefined;
        return { id: `${row.unit}/${row.id}`, cells: [
          <>{cashLabels[row.kind] ?? row.label}{row.installments.length > 0 && <>
            <br /><small>{row.installments.join(" / ")} taksit · {money(row.commission ?? "0.00")} komisyon</small></>}</>,
          <Stamp value={row.occurredAt} />, unitLabel(row.unit), amount(row.change, row.unit),
          conversion(row, row.kind === "fine_payment" ? "FINE_GRAM" : row.unit),
          <div className={styles.links}>
            {href && <Source href={href}>Hareket kaydı</Source>}
            {row.saleId && <Source href={saleLink(branch, row.saleId)}>Satış detayı</Source>}
          </div>,
        ] };
      })} />
  </>;
}

function AccountsContent({ data, branch }: { data: Accounts; branch: string }) {
  const partyLabel = (row: { party: string; partyKind: string }) => `${row.party} · ${row.partyKind === "customer" ? "Müşteri" : "Tedarikçi"}`;
  return <>
    <Table title="Cari bakiyeler" headers={["Cari kart", "Birim", "Devir", "Borç", "Alacak", "Dönem sonu"]}
      empty="Bu dönem için cari bakiye bulunamadı."
      rows={data.balances.map((row) => ({ id: `${row.partyId}/${row.unit}`, cells: [
        <Source href={accountLink(branch, row.partyId)}>{partyLabel(row)}</Source>,
        unitText(row.unit), amount(row.opening, row.unit), amount(row.debit, row.unit), amount(row.credit, row.unit),
        amount(row.closing, row.unit),
      ] }))} />
    <Table title="Cari hareketler" headers={["Cari kart", "Hareket", "İstanbul zamanı", "Borç", "Alacak", "Kayıtlı TL karşılığı", "Kaynak"]}
      rows={data.movements.map((row) => ({ id: row.id, cells: [
        partyLabel(row), row.kind === "settlement" ?
          row.partyKind === "customer" ? "Müşteri tahsilatı" : "Tedarikçi ödemesi" : accountLabels[row.kind],
        <Stamp value={row.occurredAt} />, amount(row.debit, row.unit), amount(row.credit, row.unit), conversion(row, row.unit),
        <div className={styles.links}>
          <Source href={accountLink(branch, row.partyId, row.id)}>Ekstre kaydı</Source>
          {row.purchaseId && <Source href={purchaseLink(branch, row.partyId, row.purchaseId)}>Alım kaydı</Source>}
          {row.saleId && <Source href={sourceSale(branch, row.saleId, row.isExchange)}>Satış kaydı</Source>}
          {row.cashDayId && row.cashMovementId && <Source href={cashLink(branch, row.cashDayId, row.cashMovementId)}>Kasa hareketi</Source>}
          {row.goldMovementId && <Source href={goldLink(branch, row.goldMovementId)}>Altın hareketi</Source>}
        </div>,
      ] }))} />
  </>;
}

export function ReportContent({ report, branch }: { report: Report; branch: string }) {
  switch (report.kind) {
    case "sales": return <SalesContent data={report.data} branch={branch} />;
    case "purchases": return <PurchaseContent data={report.data} branch={branch} />;
    case "stock": return <StockContent data={report.data} branch={branch} today={report.today} />;
    case "cash": return <CashContent data={report.data} branch={branch} />;
    case "accounts": return <AccountsContent data={report.data} branch={branch} />;
  }
}
