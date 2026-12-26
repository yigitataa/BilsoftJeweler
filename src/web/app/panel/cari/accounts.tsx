"use client";

import { useDraftState, DraftForm } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { CustomerOrders } from "../atolye/customer-orders";
import { decimalText } from "../decimal-text";
import { usePanelBranch } from "../panel-session";
import styles from "../panel.module.css";
import { branchValue, cashLink, goldLink, purchaseLink, recordId, saleLink, stockLink, type PanelQuery } from "../record-links";
import { CustomerBilling } from "../belgeler/document-settings";
import { DocumentDisclosure } from "../belgeler/e-documents";
import { ReceiptButton } from "../belgeler/receipt-preview";
import accountStyles from "./accounts.module.css";
import { FineSettlementForm, type FineSource } from "./fine-settlement";
import { PurchaseDocuments } from "./purchase-documents";

export type AccountParty = { id: string; kind: "customer" | "supplier"; name: string };
type Snapshot = {
  parties: AccountParty[];
  permissions: { canManageAccounts: boolean; canPurchase: boolean; canPaySupplier: boolean; canCollect: boolean };
};
type Purchase = { id: string; barcode: string; cost: string; cashAmount: string };
type Statement = {
  party: AccountParty; balanceTry: string; balanceFineGrams: string; purchases: Purchase[];
  entries: { id: string; kind: string; unit: string; debit: string; credit: string; balance: string; sourceId: string; occurredAt: string;
    sourceGoldId?: string | null;
    payment?: { unit: string; lotId: string | null; cashDayId: string | null; amountTry: string | null; rate: string | null; movementId: string }
  }[];
  openFineSources: FineSource[];
  openSources: { sourceId: string; balance: string }[];
};
type Product = { id: string; sku: string; name: string; fineness: number };
type Feedback = { text: string; error?: boolean; href?: string };
type AccountWrite = { id: string; barcode?: string; supplierId?: string };

function sourceHref(branch: string, party: AccountParty, entry: Statement["entries"][number]) {
  if (entry.sourceGoldId) return goldLink(branch, entry.sourceGoldId);
  if (party.kind === "customer" && ["sale", "refund", "settlement"].includes(entry.kind)) return saleLink(branch, entry.sourceId);
  if (party.kind === "supplier" && ["purchase", "supplier_return", "settlement"].includes(entry.kind)) return purchaseLink(branch, party.id, entry.sourceId);
}

const partyNames = { customer: "Müşteri", supplier: "Tedarikçi" };
const dateText = new Intl.DateTimeFormat("tr-TR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Istanbul" });
const entryNames: Record<string, string> = {
  opening: "Açılış", purchase: "Tedarikçi alımı", sale: "Vadeli satış", settlement: "Ödeme / tahsilat", refund: "Tam iade",
  supplier_return: "Tedarikçiye iade", fine_settlement: "Has gram borcu ödemesi",
};
const errorMessages: Record<string, string> = {
  opening_conflict: "Bu kart ve birim için açılış kaydı zaten var.",
  amount_exceeds_due: "Tutar kaynak işlemin açık borcunu aşıyor. Güncel ekstreyi kontrol edin.",
  cash_not_open: "Kasayı açtıktan sonra tekrar deneyin.",
  cash_closed: "Bugünün kasası kapalı.",
  previous_day_open: "Önceki iş gününün kasası açık.",
  settlement_conflict: "İşlem anahtarı farklı bir ödeme veya tahsilatta kullanılmış.",
  purchase_conflict: "İşlem anahtarı farklı bir alımda kullanılmış.",
};

export function Accounts({ query }: { query: PanelQuery }) {
  const { branch } = usePanelBranch();
  const supplier = branchValue(query, branch.id, "tedarikci", recordId);
  const purchase = supplier ? branchValue(query, branch.id, "alim", recordId) : undefined;
  const party = supplier ?? branchValue(query, branch.id, "cari", recordId);
  const entry = party ? branchValue(query, branch.id, "hareket", recordId) : undefined;
  return <AccountsDesk party={party} purchase={purchase} entry={entry} key={`${party ?? ""}/${purchase ?? ""}/${entry ?? ""}`} />;
}

function AccountsDesk({ party: initialParty, purchase, entry: focusedEntry }: { party?: string; purchase?: string; entry?: string }) {
  const { branch, expire, refreshSession } = usePanelBranch();
  const base = `/api/panel/branches/${branch.id}`;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [products, setProducts] = useState<Product[]>([]);
  const [partyId, setPartyId] = useDraftState(`accounts.partyId.${initialParty}`, initialParty ?? "", id => typeof id === "string" && recordId.test(id));
  const [loadedStatement, setStatement] = useState<Statement>();
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const busyRef = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  const retries = useRef(new Map<string, string>());
  const purchaseRow = useRef<HTMLTableRowElement>(null);
  const entryRow = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    if (loadedStatement?.party.id === initialParty && loadedStatement?.purchases.some(({ id }) => id === purchase)) {
      purchaseRow.current?.focus();
    }
    if (loadedStatement?.party.id === initialParty) entryRow.current?.focus();
  }, [loadedStatement, purchase, initialParty]);

  const request = useCallback(async <T,>(path: string, signal: AbortSignal, body?: object): Promise<T> => {
    const response = await fetch(base + path, {
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    if (response.status === 401) expire();
    if (response.status === 403) refreshSession();
    if (!response.ok) {
      const problem = await response.json().catch(() => null) as { status?: string } | null;
      throw new Error(problem?.status || String(response.status));
    }
    return response.json() as Promise<T>;
  }, [base, expire, refreshSession]);

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const data = await request<Snapshot>("/accounts", signal);
      if (signal.aborted) return;
      setSnapshot(data);
      if (data.permissions.canPurchase) {
        const inventory = await request<{ products: Product[] }>("/inventory", signal);
        if (!signal.aborted) setProducts(inventory.products);
      }
    } catch {
      if (!signal.aborted) setFeedback({ text: "Cari hesap bilgileri yüklenemedi.", error: true });
    }
  }, [request]);

  const loadStatement = useCallback(async (id: string, signal: AbortSignal) => {
    if (!id) return;
    setReading(true);
    try {
      const data = await request<Statement>(`/accounts/parties/${id}`, signal);
      if (!signal.aborted) setStatement(data);
    } catch {
      if (!signal.aborted) setFeedback({ text: "Ekstre yüklenemedi.", error: true });
    } finally {
      if (!signal.aborted) setReading(false);
    }
  }, [request]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    setStatement(undefined);
    setReading(false);
    void loadStatement(partyId, controller.signal);
    return () => controller.abort();
  }, [partyId, loadStatement]);

  async function submit(event: FormEvent<HTMLFormElement>, path: string, body: object,
    confirmed: (result: AccountWrite) => string | Feedback) {
    event.preventDefault();
    const signal = lifetime.current?.signal;
    if (!signal || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFeedback(undefined);
    const form = event.currentTarget;
    const key = JSON.stringify([path, body]);
    const requestId = retries.current.get(key) ?? crypto.randomUUID();
    retries.current.set(key, requestId);
    try {
      const result = await request<AccountWrite>("/accounts" + path, signal, { ...body, requestId });
      if (signal.aborted) return;
      retries.current.delete(key);
      form.reset();
      const message = confirmed(result);
      setFeedback(typeof message === "string" ? { text: message } : message);
      if (path === "/parties") await load(signal);
      else if (result.supplierId && result.supplierId !== partyId) setPartyId(result.supplierId);
      else if (partyId) await loadStatement(partyId, signal);
    } catch (error) {
      if (signal.aborted) return;
      const code = error instanceof Error ? error.message : "";
      const rejected = /^invalid_/.test(code) || code === "400";
      if (rejected) retries.current.delete(key);
      setFeedback({ error: true, text: Object.hasOwn(errorMessages, code) ? errorMessages[code] :
        rejected ? "Girilen değerleri kontrol edin." :
        code === "403" ? "Bu işlem için yetkiniz yok." :
        code === "404" ? "Kayıt bu şubede bulunamadı." :
        "İşlem sonucu alınamadı. Aynı bilgilerle tekrar deneyin." });
      if (code === "amount_exceeds_due" && partyId) await loadStatement(partyId, signal);
    } finally {
      busyRef.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  function values(event: FormEvent<HTMLFormElement>) {
    const fields = new FormData(event.currentTarget);
    return (key: string) => {
      const value = String(fields.get(key) ?? "").trim();
      return ["physical", "metal", "cost", "cash", "amount"].includes(key) ? value.replace(",", ".") : value;
    };
  }

  if (!snapshot) return <div className={accountStyles.body}>
    {feedback ? <><PanelNotice guidance="Bağlantınızı kontrol edip Tekrar dene düğmesini kullanın."
      role="alert" className={styles.error}>{feedback.text}</PanelNotice>
      <button className={styles.secondaryButton} onClick={() => {
        setFeedback(undefined);
        if (lifetime.current) void load(lifetime.current.signal);
      }}>Tekrar dene</button></> : <p role="status">Cari hesaplar yükleniyor…</p>}
  </div>;

  const { permissions, parties } = snapshot;
  const suppliers = parties.filter(({ kind }) => kind === "supplier");
  const statement = loadedStatement?.party.id === partyId ? loadedStatement : undefined;
  const party = statement?.party;
  const customer = party?.kind === "customer";

  return <div className={styles.stack}>
    {feedback && <PanelNotice guidance="Seçili cari kartı ve hareket geçmişini kontrol edin."
      occurrence={feedback} role={feedback.error ? "alert" : "status"} className={feedback.error ? styles.error : undefined}>
      {feedback.text} {feedback.href && <Link className={styles.recordLink} href={feedback.href}>Parçayı stokta aç</Link>}
    </PanelNotice>}
    <div className={accountStyles.forms}>
      {permissions.canManageAccounts && <section className={styles.surface} aria-labelledby="new-party">
        <header className={styles.sectionBar}><h2 id="new-party">Yeni cari kart</h2></header>
        <DraftForm draftKey="accounts.party" fields="kind name" className={accountStyles.body} onSubmit={(event) => {
          const read = values(event);
          void submit(event, "/parties", { name: read("name"), kind: read("kind") }, ({ id }) => {
            setPartyId(id);
            return "Cari kart kaydedildi.";
          });
        }}>
          <fieldset disabled={busy} className={accountStyles.fields}>
            <div className={accountStyles.field}><label htmlFor="account-kind">Kart türü</label>
              <select name="kind" id="account-kind"><option value="customer">Müşteri</option><option value="supplier">Tedarikçi</option></select></div>
            <label>Kart adı<input name="name" maxLength={120} required /></label>
            <button className={styles.primaryButton}>Cari kartı kaydet</button>
          </fieldset>
        </DraftForm>
      </section>}
      {permissions.canPurchase && <section className={styles.surface} id="supplier-purchase" aria-labelledby="purchase-title">
        <header className={styles.sectionBar}><h2 id="purchase-title">Tekil parça alımı</h2></header>
        <DraftForm draftKey="accounts.purchase" fields="supplier product physical metal cost cash" className={accountStyles.body} onSubmit={(event) => {
          const read = values(event);
          void submit(event, "/purchases", {
            supplierId: read("supplier"), productId: read("product"), physicalGrams: read("physical"),
            metalGrams: read("metal"), cost: read("cost"), cashAmount: read("cash"),
          }, ({ barcode }) => ({
            text: `Alım kaydedildi · ${barcode}`, href: barcode ? stockLink(branch.id, barcode) : undefined,
          }));
        }}>
          {(!suppliers.length || !products.length) && <p>Alım için bir tedarikçi ve Stok ekranında bir ürün kartı oluşturun.</p>}
          <fieldset disabled={busy || !suppliers.length || !products.length} className={accountStyles.fields}>
            <div className={accountStyles.field}><label htmlFor="purchase-supplier">Tedarikçi</label>
              <select name="supplier" id="purchase-supplier" required defaultValue=""><option value="" disabled>Seçin</option>
                {suppliers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
            <div className={accountStyles.field}><label htmlFor="purchase-product">Ürün kartı</label>
              <select name="product" id="purchase-product" required defaultValue=""><option value="" disabled>Seçin</option>
                {products.map((item) => <option key={item.id} value={item.id}>{item.sku} · {item.name}</option>)}</select></div>
            <div className={accountStyles.formRow}>
              <label>Fiziksel gram<input name="physical" inputMode="decimal" required /></label>
              <label>Metal gram<input name="metal" inputMode="decimal" required /></label>
              <label>Alış maliyeti (TL)<input name="cost" inputMode="decimal" required /></label>
              <label>Alımda ödenen nakit (TL)<input name="cash" inputMode="decimal" defaultValue="0" required /></label>
            </div>
            <button className={styles.primaryButton}>Alımı kaydet</button>
          </fieldset>
        </DraftForm>
      </section>}
    </div>

    {(permissions.canPurchase || purchase) && <PurchaseDocuments branch={branch.id} suppliers={suppliers} products={products}
      canWrite={permissions.canPurchase} initialId={purchase} request={request} refreshStatement={(supplierId) => {
        if (supplierId !== partyId) setPartyId(supplierId);
        else if (lifetime.current) void loadStatement(supplierId, lifetime.current.signal);
      }} />}

    <section className={styles.surface} aria-labelledby="statement-title">
      <header className={styles.sectionBar}><h2 id="statement-title">Cari ekstre</h2></header>
      <div className={accountStyles.body}>
        <div className={accountStyles.field}><label htmlFor="account-card">Cari kart</label>
          <select id="account-card" value={partyId} disabled={busy} onChange={(event) => setPartyId(event.target.value)}>
            <option value="">Kart seçin</option>
            {parties.map((item) => <option key={item.id} value={item.id}>{item.name} · {partyNames[item.kind]}</option>)}
          </select></div>
        {reading && <p role="status">Ekstre yükleniyor…</p>}
        {!partyId && <p className={styles.hint}>{parties.length ? "Ekstreyi görmek için cari kart seçin." : "Bu şubede cari kart bulunamadı."}</p>}
        {statement && <div className={styles.stack}>
          <h3 className={accountStyles.partyTitle}>{statement.party.name} <small>{partyNames[statement.party.kind]}</small></h3>
          {focusedEntry && statement.party.id === initialParty && !statement.entries.some(({ id }) => id === focusedEntry) &&
            <PanelNotice guidance="Seçili cari kartı ve hareket geçmişini kontrol edin."
              role="alert" className={styles.error}>Cari hareket bu kartta bulunamadı.</PanelNotice>}
          {customer && permissions.canManageAccounts && <DocumentDisclosure key={statement.party.id} label="Müşteri belge bilgileri">
            <CustomerBilling id={statement.party.id} />
          </DocumentDisclosure>}
          <dl className={accountStyles.balances}>
            <div><dt>TL bakiye</dt><dd data-testid="account-try">{decimalText(statement.balanceTry, "TL")}</dd></div>
            <div><dt>Has gram bakiye</dt><dd data-testid="account-grams">{decimalText(statement.balanceFineGrams, "g")}</dd></div>
          </dl>
          {customer && <CustomerOrders key={statement.party.id} id={statement.party.id} branch={branch.id} />}
          <p className={styles.hint}>{customer ? "Pozitif bakiye müşterinin borcunu gösterir." : "Pozitif bakiye tedarikçiye olan borcu gösterir."} Negatif bakiye alacağı gösterir.</p>
          <div className={`${styles.tableArea} ${accountStyles.tableScroll}`} role="region" aria-label="Cari hareketler tablosu" tabIndex={0}>
            <table className={styles.table} aria-label="Cari hareketler">
              <thead><tr><th>Hareket</th><th>Tarih</th><th>Kaynak referansı</th><th>Birim</th><th className={styles.numeric}>Borç</th><th className={styles.numeric}>Alacak / kapanan</th><th className={styles.numeric}>Kalan bakiye</th></tr></thead>
              <tbody>{statement.entries.length ? statement.entries.map((entry) => {
                const href = sourceHref(branch.id, statement.party, entry);
                const unit = entry.unit === "TRY" ? "TL" : "g";
                return <tr key={entry.id} ref={entry.id === focusedEntry ? entryRow : undefined}
                  tabIndex={entry.id === focusedEntry ? -1 : undefined}
                  className={entry.id === focusedEntry ? styles.recordTarget : undefined}><th scope="row">{entry.kind === "settlement"
                  ? customer ? "Müşteri tahsilatı" : "Tedarikçi ödemesi" : entryNames[entry.kind]}</th>
                  <td>{dateText.format(new Date(entry.occurredAt))}</td><td>{href ? <Link className={styles.recordLink} href={href}>Kaynak kaydı aç</Link> : <code>{entry.sourceId}</code>}{entry.payment && <>
                    <br />{entry.payment.cashDayId
                      ? <Link className={styles.recordLink} href={cashLink(branch.id, entry.payment.cashDayId, entry.payment.movementId)}>TL kasa hareketi</Link>
                      : <Link className={styles.recordLink} href={goldLink(branch.id, entry.payment.movementId)}>Altın hareketi</Link>}
                    <br /><code>{entry.payment.movementId}</code>
                    {entry.payment.lotId && <><br />Kaynak parti <Link className={styles.recordLink} href={goldLink(branch.id, entry.payment.lotId)}><code>{entry.payment.lotId}</code></Link></>}
                  </>}</td><td>{entry.unit === "TRY" ? "TL" : "Has gram"}
                    {entry.payment && <><br />{entry.payment.amountTry && entry.payment.rate
                      ? `TL ödeme ${decimalText(entry.payment.amountTry, "TL")} · kur ${decimalText(entry.payment.rate, "TL / has g")}`
                      : "Fiziksel altın ödemesi"}</>}</td>
                  <td className={styles.numeric}>{decimalText(entry.debit, unit)}</td><td className={styles.numeric}>{decimalText(entry.credit, unit)}</td><td className={styles.numeric}>{decimalText(entry.balance, unit)}
                    {(entry.kind === "settlement" || entry.kind === "fine_settlement") && <><br />
                      <ReceiptButton id={entry.id} label={customer ? "Tahsilat fişi önizle" : "Ödeme fişi önizle"} /></>}
                  </td></tr>;
              }) : <tr><td colSpan={7}>Cari hareket bulunamadı.</td></tr>}</tbody>
            </table>
          </div>
          {purchase && party?.id === initialParty && !statement.purchases.some(({ id }) => id === purchase) &&
            <PanelNotice guidance="Alım belgesindeki tedarikçiyi seçip hareket listesini yeniden açın."
              role="alert">Alım kaydı bu tedarikçide bulunamadı.</PanelNotice>}
          {statement.purchases.length > 0 && <div className={`${styles.tableArea} ${accountStyles.tableScroll}`} role="region" aria-label="Tedarikçi alımları tablosu" tabIndex={0}>
            <table className={styles.table} aria-label="Tedarikçi alımları">
              <thead><tr><th>Barkod</th><th>Alım referansı</th><th>Alış maliyeti</th><th>Alımda nakit</th></tr></thead>
              <tbody>{statement.purchases.map((item) => <tr key={item.id}
                ref={item.id === purchase ? purchaseRow : undefined} tabIndex={item.id === purchase ? -1 : undefined}
                className={item.id === purchase ? styles.recordTarget : undefined}>
                <th scope="row"><Link className={styles.recordLink} href={stockLink(branch.id, item.barcode)}><code>{item.barcode}</code></Link></th>
                <td><Link className={styles.recordLink} href={purchaseLink(branch.id, statement.party.id, item.id)}>Belgeyi aç</Link>
                  <br /><code>{item.id}</code></td>
                <td>{decimalText(item.cost, "TL")}</td><td>{decimalText(item.cashAmount, "TL")}</td></tr>)}</tbody>
            </table>
          </div>}
          <div className={`${accountStyles.forms} ${accountStyles.statementForms}`} key={partyId}>
            {permissions.canManageAccounts && <DraftForm draftKey={`accounts.opening.${partyId}`} fields="unit direction amount" aria-label="Cari açılış bakiyesi" onSubmit={(event) => {
              const read = values(event);
              void submit(event, `/parties/${partyId}/opening`,
                { unit: read("unit"), direction: read("direction"), amount: read("amount") }, () => "Açılış bakiyesi kaydedildi.");
            }}>
              <fieldset disabled={busy} className={accountStyles.fields}>
                <legend>Açılış bakiyesi</legend>
                <div className={accountStyles.formRow}>
                  <div className={accountStyles.field}><label htmlFor="opening-unit">Birim</label>
                    <select name="unit" id="opening-unit"><option value="TRY">TL</option><option value="FINE_GRAM">Has gram</option></select></div>
                  <div className={accountStyles.field}><label htmlFor="opening-direction">Yön</label>
                    <select name="direction" id="opening-direction"><option value="debit">Borç</option><option value="credit">Alacak</option></select></div>
                </div>
                <label>Açılış tutarı<input name="amount" required inputMode="decimal" /></label>
                <button className={styles.secondaryButton}>Açılışı kaydet</button>
              </fieldset>
            </DraftForm>}
            {!(customer ? permissions.canCollect : permissions.canPaySupplier) &&
              (statement.openSources.length > 0 || statement.openFineSources.length > 0) &&
              <p className={styles.hint}>{customer ? "Bu şubede tahsilat yetkiniz yok." : "Bu şubede tedarikçi ödeme yetkiniz yok."}</p>}
            {!customer && permissions.canPaySupplier && <FineSettlementForm partyId={partyId}
              sources={statement.openFineSources} disabled={busy} onSaved={async () => {
                const signal = lifetime.current?.signal;
                if (signal) await loadStatement(partyId, signal);
              }} />}
            {(customer ? permissions.canCollect : permissions.canPaySupplier) && statement.openSources.length > 0 &&
              <DraftForm draftKey={`accounts.settle.${partyId}`} fields="source amount" aria-label={customer ? "Müşteri tahsilatı" : "Tedarikçi ödemesi"} onSubmit={(event) => {
                const read = values(event);
                const path = customer ? `/sales/${read("source")}/collections` : `/purchases/${read("source")}/payments`;
                void submit(event, path, { amount: read("amount") }, () => customer ? "Tahsilat kaydedildi." : "Ödeme kaydedildi.");
              }}>
                <fieldset disabled={busy} className={accountStyles.fields}>
                  <legend>{customer ? "Müşteri tahsilatı" : "Tedarikçi ödemesi"}</legend>
                  <div className={accountStyles.field}><label htmlFor="settlement-source">{customer ? "Açık satış" : "Açık alım"}</label>
                    <select name="source" id="settlement-source" required defaultValue="">
                      <option value="" disabled>Kaynak işlem seçin</option>
                      {statement.openSources.map((source) => <option key={source.sourceId} value={source.sourceId}>
                        {decimalText(source.balance, "TL")} · {source.sourceId}</option>)}
                    </select></div>
                  <label>{customer ? "Tahsilat tutarı (TL)" : "Ödeme tutarı (TL)"}<input name="amount" required inputMode="decimal" /></label>
                  <button className={styles.primaryButton}>{customer ? "Tahsilatı kaydet" : "Ödemeyi kaydet"}</button>
                </fieldset>
              </DraftForm>}
          </div>
        </div>}
      </div>
    </section>
  </div>;
}
