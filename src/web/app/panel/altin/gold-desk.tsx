"use client";

import { useDraftState, DraftForm } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { AccountParty } from "../cari/accounts";
import { decimalText } from "../decimal-text";
import styles from "../panel.module.css";
import { branchValue, goldLink, recordId, workshopLink, type PanelQuery } from "../record-links";
import { usePanelBranch } from "../panel-session";
import layout from "./gold.module.css";

type Operation = "purchase" | "trade";
type Settlement = "cash" | "account" | "none";
type Weighing = { customerId: string; physicalGrams: string; metalGrams: string; fineness: number; agreedAmount: string };
type Quote = { fineGrams: string; pricePerFineGram: string; referenceValue: string; agreedAmount: string;
  barcode: string | null; productName: string | null; saleAmount: string | null; difference: string | null };
type Draft = { weighing: Weighing; barcode: string | null; quote: Quote };
type Receipt = { id: string; customerName: string; barcode: string | null; physicalGrams: string; metalGrams: string;
  fineGrams: string; fineness: number; pricePerFineGram: string; agreedAmount: string; cashDelta: string;
  saleAmount: string | null; difference: string | null; settlement: Settlement; productName: string | null; occurredAt: string };
type Movement = { id: string; receiptId: string; kind: "received" | "withdrawn" | "reversed" | "supplier_payment" | "conversion_out"; fineGrams: string;
  reason: string; occurredAt: string; cashDelta: string | null; dueReversed: string | null };
type Snapshot = {
  permissions: { canBuy: boolean; canExchange: boolean; canReverse: boolean; canWithdraw: boolean };
  pricePerFineGram: string | null; balanceFineGrams: string;
  lots: { receipt: Receipt; status: "available" | "withdrawn" | "reversed" | "settled" | "conversion_out"; remainingFineGrams: string }[]; movements: Movement[];
};
type Trade = { trade: Receipt; exit: Movement | null; reversal: { cashDelta: string; dueReversed: string } | null;
  productReturnable: boolean };
type Notice = { message: string; error?: boolean };

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const lotState = { available: "Elde", withdrawn: "Çıkışı yapıldı", reversed: "Müşteriye iade edildi", settled: "Tedarikçiye ödendi", conversion_out: "Dönüşüme çıktı" };
const movementNames = { received: "Hurda girişi", withdrawn: "Hurda çıkışı", reversed: "Takas iadesi", supplier_payment: "Has gram borcu ödemesi", conversion_out: "Dönüşüm için hurda çıkışı" };
const dates = new Intl.DateTimeFormat("tr-TR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Istanbul" });
const errors: Record<string, string> = {
  cash_not_open: "Bugünün TL kasasını açın.",
  cash_closed: "Bugünün TL kasası kapalı.",
  previous_day_open: "Önceki iş gününün TL kasasını kapatın.",
  invalid_weighing: "Ağırlıkları, milyemi ve üzerinde anlaşılan TL bedelini kontrol edin.",
  invalid_settlement: "Ödeme biçimi TL farkına uymuyor. Tutarları kontrol edin.",
  invalid_sale: "Barkodu ve satış fiyatını kontrol edin.",
  invalid_reversal: "İade tutarlarını ve ürünün fiziksel teslimini kontrol edin.",
  invalid_withdrawal: "Hurda çıkışı için gerekçe girin.",
  price_changed: "Ürün satış fiyatı değişti. Hesabı yenileyin.",
  purchase_price_changed: "Hurda alış referans fiyatı değişti. Hesabı yenileyin.",
  purchase_price_unavailable: "Bu şubede güncel has gram alış fiyatı yok. Fiyatlar ekranında Has Gram Altın alış kurunu kontrol edin.",
  piece_unavailable: "Barkodlu parça işlem için uygun durumda değil.",
  scrap_unavailable: "Hurda partisi elde değil. Takas iadesi yapılamaz.",
  already_reversed: "Bu takasın iadesi kaydedilmiş.",
  reversal_changed: "Tahsilat durumu değişti. Asıl takası yeniden getirip güncel iadeyi kontrol edin.",
  movement_conflict: "Bu istek anahtarı farklı bir harekette kullanılmış.",
  receipt_conflict: "Bu istek anahtarı farklı bir alım veya satışta kullanılmış.",
  "403": "Bu şubede bu işlem için yetkiniz yok.",
  "404": "Kayıt bu şubede bulunamadı.",
};

export function GoldDesk({ query }: { query: PanelQuery }) {
  const { branch, expire, refreshSession } = usePanelBranch();
  const sourceRow = useRef<HTMLTableRowElement>(null);
  const movementId = branchValue(query, branch.id, "hareket", recordId);
  const base = `/api/panel/branches/${branch.id}`;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  useEffect(() => {
    if (movementId && snapshot && sourceRow.current) {
      sourceRow.current.scrollIntoView({ block: "center" });
      sourceRow.current.focus({ preventScroll: true });
    }
  }, [movementId, snapshot]);
  const [customers, setCustomers] = useState<AccountParty[]>([]);
  const [operation, setOperation] = useDraftState<Operation>("gold-desk.operation", "purchase",
    v => !!v && ["purchase", "trade"].includes(v));
  const [draft, setDraft] = useState<Draft>();
  const [settlement, setSettlement] = useDraftState<Settlement>("gold-desk.settlement", "cash",
    v => !!v && ["cash", "account", "none"].includes(v));
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<Receipt>();
  const [trade, setTrade] = useState<Trade>();
  const [tradeReference, setTradeReference] = useDraftState("gold-desk.tradeReference", "");
  const [confirmedProduct, setConfirmedProduct] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const controller = useRef<AbortController | null>(null);
  const active = useRef(false);
  const keys = useRef(new Map<string, string>());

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
    const data = await request<Snapshot>("/gold", signal);
    if (!signal.aborted) setSnapshot(data);
    return data;
  }, [request]);

  const initialize = useCallback(async (signal: AbortSignal) => {
    try {
      const data = await load(signal);
      if (data.permissions.canBuy || data.permissions.canExchange) {
        const { parties } = await request<{ parties: AccountParty[] }>("/accounts", signal);
        if (!signal.aborted) {
          setCustomers(parties.filter(({ kind }) => kind === "customer"));
          if (!data.permissions.canBuy || !data.permissions.canExchange) setOperation(data.permissions.canBuy ? "purchase" : "trade");
        }
      }
    } catch {
      if (!signal.aborted) setNotice({ message: "Altın kasası veya müşteri listesi yüklenemedi.", error: true });
    }
  }, [load, request, setOperation]);

  useEffect(() => {
    const lifetime = new AbortController();
    controller.current = lifetime;
    void initialize(lifetime.signal);
    return () => lifetime.abort();
  }, [initialize]);

  useEffect(() => {
    const lifetime = new AbortController();
    async function refreshPrice() {
      if (active.current || document.hidden) return;
      try {
        const { pricePerFineGram } = await request<Snapshot>("/gold", lifetime.signal);
        if (!lifetime.signal.aborted && !active.current) {
          setSnapshot(current => current && { ...current, pricePerFineGram });
        }
      } catch {
        // Sonraki sorguda yeniden dene. Sunucu onay anında kuru tekrar denetler.
      }
    }
    const timer = window.setInterval(refreshPrice, 15000);
    return () => {
      lifetime.abort();
      window.clearInterval(timer);
    };
  }, [request]);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    const signal = controller.current?.signal;
    if (!signal || active.current) return;
    active.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      await action(signal);
    } catch (error) {
      if (!signal.aborted) {
        const status = error instanceof Error ? error.message : "";
        if (["price_changed", "piece_unavailable"].includes(status)) setDraft(undefined);
        if (status === "purchase_price_changed" || status === "purchase_price_unavailable") {
          setDraft(undefined);
          await load(signal).catch(() => undefined);
        }
        if (status === "reversal_changed") setTrade(undefined);
        setNotice({ error: true, message: Object.hasOwn(errors, status) ? errors[status] :
          status === "400" ? "İşlem bilgilerini kontrol edin." :
            "İşlem sonucu alınamadı. Aynı bilgilerle tekrar deneyin." });
      }
    } finally {
      active.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  async function write<T>(path: string, body: object, signal: AbortSignal) {
    const key = JSON.stringify([path, body]);
    const requestId = keys.current.get(key) ?? crypto.randomUUID();
    keys.current.set(key, requestId);
    const saved = await request<T>(path, signal, { ...body, requestId });
    keys.current.delete(key);
    return saved;
  }

  function quote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const amount = (name: string) => String(fields.get(name) ?? "").trim().replace(",", ".");
    const weighing = {
      customerId: amount("customer"), physicalGrams: amount("physical"), metalGrams: amount("metal"),
      fineness: Number(amount("fineness")), agreedAmount: amount("agreed"),
    };
    const barcode = operation === "trade" ? amount("barcode").toUpperCase() : null;
    void run(async (signal) => {
      setDraft(undefined);
      const result = await request<Quote>("/gold/quote", signal, { weighing, barcode });
      if (signal.aborted) return;
      setDraft({ weighing, barcode, quote: result });
      setSettlement(result.difference === "0.00" ? "none" :
        result.difference && !result.difference.startsWith("-") && settlement === "account" ? "account" : "cash");
    });
  }

  function save() {
    if (!draft) return;
    void run(async (signal) => {
      const saved = await write<Receipt>("/gold/receipts", {
        weighing: draft.weighing, barcode: draft.barcode, expectedUnitPrice: draft.quote.pricePerFineGram,
        expectedSaleAmount: draft.quote.saleAmount, settlement,
      }, signal);
      if (signal.aborted) return;
      setReceipt(saved);
      setDraft(undefined);
      form.current?.reset();
      setSettlement("cash");
      setNotice({ message: saved.barcode ? "Takas kaydedildi." : "Hurda alımı kaydedildi." });
      await load(signal);
    });
  }

  function findTrade(id: string) {
    void run(async (signal) => {
      setTrade(undefined);
      setConfirmedProduct(false);
      if (!uuid.test(id)) {
        setNotice({ error: true, message: "Asıl takas referansını girin." });
        return;
      }
      const detail = await request<Trade>(`/gold/trades/${id}`, signal);
      if (!signal.aborted) setTrade(detail);
    });
  }

  function reverse() {
    if (!trade?.reversal || !confirmedProduct) return;
    const { id } = trade.trade;
    const proposal = trade.reversal;
    void run(async (signal) => {
      const exit = await write<Movement>(`/gold/trades/${id}/reverse`, {
        productReturned: true, expectedCashDelta: proposal.cashDelta, expectedDue: proposal.dueReversed,
      }, signal);
      if (signal.aborted) return;
      setTrade({ ...trade, exit, reversal: null, productReturnable: false });
      setNotice({ message: "Takas iadesi kaydedildi." });
      await load(signal);
    });
  }

  function withdraw(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const used = event.currentTarget;
    const fields = new FormData(used);
    const id = String(fields.get("lot") ?? "");
    const reason = String(fields.get("reason") ?? "").trim();
    void run(async (signal) => {
      const exit = await write<Movement>(`/gold/receipts/${id}/withdraw`, { reason }, signal);
      if (signal.aborted) return;
      used.reset();
      if (trade?.trade.id === id) setTrade({ ...trade, exit, reversal: null });
      setNotice({ message: "Hurda çıkışı kaydedildi." });
      await load(signal);
    });
  }

  function refresh() {
    const signal = controller.current?.signal;
    if (signal) {
      setNotice(undefined);
      void initialize(signal);
    }
  }

  if (!snapshot) return <div className={styles.stack}>
    {notice ? <><PanelNotice guidance="Bağlantınızı kontrol edip Tekrar dene düğmesini kullanın."
      className={styles.error} role="alert">{notice.message}</PanelNotice>
      <button className={styles.secondaryButton} onClick={refresh}>Tekrar dene</button></> : <p role="status">Altın kasası yükleniyor…</p>}
  </div>;

  const { permissions, lots, movements } = snapshot;
  const currentLots = lots.filter(({ status }) => status === "available");
  const canIntake = permissions.canBuy || permissions.canExchange;

  return <div className={styles.stack}>
    {notice && <PanelNotice guidance="İşlem geçmişinde parçanın son durumuna bakın. Kayıt varsa aynı işlemi yeniden göndermeyin."
      className={notice.error ? styles.error : undefined} occurrence={notice} role={notice.error ? "alert" : "status"}>{notice.message}</PanelNotice>}
    <section className={styles.surface} aria-labelledby="gold-balance">
      <header className={styles.sectionBar}><h2 id="gold-balance">Altın kasası</h2></header>
      <dl className={`${layout.summary} ${layout.body}`}>
        <div><dt>Toplam has gram bakiyesi</dt><dd data-testid="fine-gold-balance">{decimalText(snapshot.balanceFineGrams, "g")}</dd></div>
        {snapshot.pricePerFineGram && <div><dt>Alış referans fiyatı</dt>
          <dd>{decimalText(snapshot.pricePerFineGram, "TL / has g")}</dd></div>}
      </dl>
    </section>

    <div className={layout.columns}>
      {canIntake && <section className={styles.surface} aria-labelledby="gold-intake">
        <header className={styles.sectionBar}><h2 id="gold-intake">Alım ve takas</h2></header>
        <div className={layout.body}>
          {!snapshot.pricePerFineGram && <PanelNotice className={styles.error} role="alert">{errors.purchase_price_unavailable} <Link href="/panel/fiyatlar">Fiyatları aç</Link></PanelNotice>}
          {!customers.length && <p>Cari Hesaplar’dan müşteri kartı ekleyin veya müşteri listesini yenileyin.{" "}
            <button className={styles.secondaryButton} type="button" disabled={busy} onClick={refresh}>Müşterileri yenile</button></p>}
          <div className={layout.field}><label htmlFor="gold-operation">İşlem türü</label>
            <select id="gold-operation" value={operation} disabled={busy} onChange={(event) => {
              setOperation(event.target.value as Operation); setDraft(undefined);
            }}>
              {permissions.canBuy && <option value="purchase">Nakit hurda alımı</option>}
              {permissions.canExchange && <option value="trade">Takas</option>}
            </select></div>
          <DraftForm draftKey="gold-desk.weigh" fields="customer barcode physical metal fineness agreed" ref={form} onSubmit={quote} onChange={() => setDraft(undefined)}>
            <fieldset className={layout.fields} disabled={busy || !snapshot.pricePerFineGram || !customers.length}>
              <div className={layout.field}><label htmlFor="gold-customer">Müşteri</label>
                <select id="gold-customer" name="customer" defaultValue="" required>
                  <option value="" disabled>Seçin</option>
                  {customers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select></div>
              {operation === "trade" && <label>Ürün barkodu<input name="barcode" required maxLength={16} autoComplete="off" /></label>}
              <div className={layout.pair}>
                <label>Fiziksel ağırlık (g)<input name="physical" inputMode="decimal" required /></label>
                <label>Metal ağırlığı (g)<input name="metal" inputMode="decimal" required /></label>
                <label>Milyem<input name="fineness" type="number" min={1} max={1000} step={1} required /></label>
                <label>Anlaşılan hurda bedeli (TL)<input name="agreed" inputMode="decimal" required /></label>
              </div>
              <button className={styles.secondaryButton}>Hesabı göster</button>
            </fieldset>
          </DraftForm>
          {draft && <div className={layout.preview} aria-live="polite">
            <h3>İşlem önizlemesi</h3>
            <dl className={styles.ledger}>
              {draft.quote.productName && <div><dt>Satılacak parça</dt><dd>{draft.quote.productName} · {draft.quote.barcode}</dd></div>}
              {draft.quote.saleAmount && <div><dt>Satış bedeli</dt><dd>{decimalText(draft.quote.saleAmount, "TL")}</dd></div>}
              <div><dt>Fiziksel gram</dt><dd>{scaleText(draft.weighing.physicalGrams)} g</dd></div>
              <div><dt>Metal gram</dt><dd>{scaleText(draft.weighing.metalGrams)} g</dd></div>
              <div><dt>Milyem</dt><dd>{draft.weighing.fineness} milyem</dd></div>
              <div><dt>Hurda has gramı</dt><dd>{decimalText(draft.quote.fineGrams, "g")}</dd></div>
              <div><dt>Hurda referans değeri</dt><dd>{decimalText(draft.quote.referenceValue, "TL")}</dd></div>
              <div><dt>Anlaşılan hurda bedeli</dt><dd>{decimalText(draft.quote.agreedAmount, "TL")}</dd></div>
              {draft.quote.difference !== null && <div><dt>Takas farkı</dt><dd>{tradeDifference(draft.quote.difference)}</dd></div>}
            </dl>
            {draft.quote.difference !== null && <div className={layout.field}><label htmlFor="gold-settlement">Farkın kaydı</label>
              <select id="gold-settlement" value={settlement} disabled={busy}
                onChange={(event) => setSettlement(event.target.value as Settlement)}>
                {draft.quote.difference === "0.00" ? <option value="none">Fark yok</option> : <>
                  <option value="cash">{draft.quote.difference.startsWith("-") ? "Mağaza nakit öder" : "Müşteri nakit öder"}</option>
                  {!draft.quote.difference.startsWith("-") && <option value="account">Müşteri carisine yaz</option>}
                </>}
              </select></div>}
            <button className={styles.primaryButton} type="button" disabled={busy} onClick={save}>
              {draft.barcode ? "Takası onayla" : "Hurda alımını onayla"}
            </button>
          </div>}
          {receipt && <div className={layout.field}>
            <label htmlFor="gold-receipt">{receipt.barcode ? "Takas referansı" : "Hurda alım referansı"}</label>
            <input id="gold-receipt" value={receipt.id} readOnly onFocus={(event) => event.currentTarget.select()} />
          </div>}
        </div>
      </section>}

      {permissions.canReverse && <section className={styles.surface} aria-labelledby="gold-return">
        <header className={styles.sectionBar}><h2 id="gold-return">Takas iadesi</h2></header>
        <div className={layout.body}>
          <form className={layout.fields} onSubmit={(event) => { event.preventDefault(); findTrade(tradeReference.trim()); }}>
            <label>Asıl takas referansı<input maxLength={36} value={tradeReference} required disabled={busy} onChange={(event) => {
              setTradeReference(event.target.value); setTrade(undefined); setConfirmedProduct(false);
            }} /></label>
            <button className={styles.secondaryButton} disabled={busy}>Takası bul</button>
          </form>
          {trade && <>
            <dl className={styles.ledger}>
              <div><dt>Satılan parça</dt><dd>{trade.trade.productName} · {trade.trade.barcode}</dd></div>
              <div><dt>Müşteri</dt><dd>{trade.trade.customerName}</dd></div>
              <div><dt>Asıl hurda partisi</dt><dd><Link className={styles.recordLink} href={goldLink(branch.id, trade.trade.id)}>{decimalText(trade.trade.fineGrams, "g")}</Link></dd></div>
              <div><dt>Asıl TL farkı</dt><dd>{tradeDifference(trade.trade.difference ?? "0.00")}</dd></div>
              {trade.reversal && <>
                <div><dt>Kasa ters hareketi</dt><dd>{cashText(trade.reversal.cashDelta)}</dd></div>
                <div><dt>Kapatılacak cari borç</dt><dd>{decimalText(trade.reversal.dueReversed, "TL")}</dd></div>
              </>}
              {trade.exit?.kind === "reversed" && <>
                <div><dt>İade referansı</dt><dd><code>{trade.exit.id}</code></dd></div>
                <div><dt>İade kasa hareketi</dt><dd>{cashText(trade.exit.cashDelta ?? "0.00")}</dd></div>
                <div><dt>Kapatılan cari borç</dt><dd>{decimalText(trade.exit.dueReversed ?? "0.00", "TL")}</dd></div>
              </>}
            </dl>
            {trade.exit?.kind === "withdrawn" && <PanelNotice guidance="İşlem geçmişinde parçanın son durumuna bakın. Kayıt varsa aynı işlemi yeniden göndermeyin."
              className={styles.error} role="alert">{errors.scrap_unavailable}</PanelNotice>}
            {trade.exit?.kind === "reversed" && <p role="status">Takas iadesi kaydedildi.</p>}
            {trade.reversal && (trade.productReturnable ? <>
              <p>Hurda partisi elde. İade onayında müşteriye hurda çıkışı kaydedilir.</p>
              <label className={layout.check}><input type="checkbox" checked={confirmedProduct}
                disabled={busy} onChange={(event) => setConfirmedProduct(event.target.checked)} />
                Barkodlu ürünü müşteriden fiziksel olarak teslim aldım.</label>
              <button className={styles.primaryButton} disabled={busy || !confirmedProduct}
                onClick={reverse}>Takas iadesini onayla</button>
            </> : <PanelNotice guidance="İşlem geçmişinde parçanın son durumuna bakın. Kayıt varsa aynı işlemi yeniden göndermeyin."
              className={styles.error} role="alert">{errors.piece_unavailable}</PanelNotice>)}
          </>}
        </div>
      </section>}
    </div>

    <section className={styles.surface} aria-labelledby="scrap-stock">
      <header className={styles.sectionBar}><h2 id="scrap-stock">Hurda stoku</h2><Link href="/panel/atolye?gorunum=hurda">Hurda dönüşümü</Link></header>
      <div className={`${styles.tableArea} ${layout.scroll}`} role="region" aria-label="Hurda partileri tablosu" tabIndex={0}>
        <table className={styles.table} aria-label="Hurda partileri">
          <thead><tr><th>Müşteri ve kaynak</th><th>Durum</th><th>Fiziksel / metal</th><th>Milyem</th><th className={styles.numeric}>İlk has gram</th><th className={styles.numeric}>Kullanılabilir has gram</th>
            <th>Alış referansı</th><th>Anlaşılan bedel</th></tr></thead>
          <tbody>{lots.length ? lots.map(({ receipt: item, status, remainingFineGrams }) => <tr key={item.id} ref={item.id === movementId ? sourceRow : undefined} tabIndex={item.id === movementId ? -1 : undefined} className={item.id === movementId ? styles.recordTarget : undefined}>
            <th scope="row">{item.customerName}<br /><code>{item.id}</code></th><td>{lotState[status]}</td>
            <td>{decimalText(item.physicalGrams, "g")} / {decimalText(item.metalGrams, "g")}</td><td>{item.fineness}</td>
            <td className={styles.numeric}>{decimalText(item.fineGrams, "g")}</td><td className={styles.numeric}>{decimalText(remainingFineGrams, "has g")}</td><td>{decimalText(item.pricePerFineGram, "TL / has g")}</td>
            <td>{decimalText(item.agreedAmount, "TL")}</td>
          </tr>) : <tr><td colSpan={8}>Hurda partisi bulunamadı.</td></tr>}</tbody>
        </table>
      </div>
      {permissions.canWithdraw && currentLots.length > 0 && <DraftForm draftKey="gold-desk.withdraw" fields="lot reason" className={layout.body} onSubmit={withdraw}>
        <fieldset className={layout.fields} disabled={busy}>
          <legend>Hurda çıkışı</legend>
          <div className={layout.field}><label htmlFor="gold-withdraw-lot">Elden çıkan hurda partisi</label>
            <select id="gold-withdraw-lot" name="lot" defaultValue="" required>
              <option value="" disabled>Seçin</option>
              {currentLots.map(({ receipt: item, remainingFineGrams }) => <option key={item.id} value={item.id}>
                {item.customerName} · {decimalText(remainingFineGrams, "g")} · {item.id}</option>)}
            </select></div>
          <label>Çıkış gerekçesi<input name="reason" maxLength={240} required /></label>
          <button className={styles.secondaryButton}>Hurda çıkışını kaydet</button>
        </fieldset>
      </DraftForm>}
    </section>

    <section className={styles.surface} aria-labelledby="gold-movements">
      <header className={styles.sectionBar}><h2 id="gold-movements">Altın kasası hareketleri</h2></header>
      <div className={`${styles.tableArea} ${layout.scroll}`} role="region" aria-label="Has gram hareketleri tablosu" tabIndex={0}>
        <table className={styles.table} aria-label="Has gram hareketleri">
          <thead><tr><th>Tarih</th><th>Hareket</th><th>Kaynak referansı</th><th>Has gram</th><th>Gerekçe</th></tr></thead>
          <tbody>{movements.length ? movements.map((item) => <tr key={item.id} ref={item.id === movementId ? sourceRow : undefined} tabIndex={item.id === movementId ? -1 : undefined} className={item.id === movementId ? styles.recordTarget : undefined}>
            <td>{dates.format(new Date(item.occurredAt))}</td><th scope="row">{movementNames[item.kind]}</th>
            <td><Link className={styles.recordLink} href={goldLink(branch.id, item.receiptId)}>Kaynak partiyi aç</Link><br /><code>{item.receiptId}</code>{item.kind === "conversion_out" && <><br /><Link href={workshopLink(branch.id, item.id)}>Dönüşüm kaydı</Link></>}</td>
            <td>{item.kind === "received" ? "+" : "−"}{decimalText(item.fineGrams, "g")}</td><td>{item.reason}</td>
          </tr>) : <tr><td colSpan={5}>Has gram hareketi bulunamadı.</td></tr>}</tbody>
        </table>
      </div>
    </section>
  </div>;
}

function scaleText(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return `${whole},${fraction.padEnd(3, "0")}`;
}

function cashText(value: string) {
  if (value === "0.00") return decimalText(value, "TL");
  return value.startsWith("-") ? `${decimalText(value.slice(1), "TL")} çıkış` : `${decimalText(value, "TL")} giriş`;
}

function tradeDifference(value: string) {
  if (value === "0.00") return decimalText(value, "TL");
  return value.startsWith("-")
    ? `${decimalText(value.slice(1), "TL")} mağaza öder`
    : `${decimalText(value, "TL")} müşteri öder`;
}
