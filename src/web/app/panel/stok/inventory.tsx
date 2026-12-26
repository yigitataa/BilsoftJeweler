"use client";

import { useDraftState, DraftForm } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { decimalText } from "../decimal-text";
import { usePanelBranch } from "../panel-session";
import panel from "../panel.module.css";
import { branchValue, linkedBarcode, type PanelQuery } from "../record-links";
import { stockBarcode } from "./code128";
import { TvEditor } from "./tv-editor";
import { StockLabel } from "./stock-label";
import styles from "./stock.module.css";

type Product = { id: string; sku: string; name: string; category: string; fineness: number; salePriceTry: string };
type Piece = { productId: string; barcode: string; fineness: number; physicalGrams: string; metalGrams: string; fineGrams: string; available: boolean; supplierReturned?: boolean; custody?: "missing" | "in_transit" | "transferred" };
type Snapshot = { permissions: { canWriteCatalog: boolean; canReceiveStock: boolean }; products: Product[]; pieces: Piece[] };
type Notice = { text: string; error?: boolean };
type Action = "product" | "receipt" | "search" | "label";

const formText = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const decimalInput = (form: FormData, key: string) => formText(form, key).replace(",", ".");

function errorText(status: number, action: Action) {
  if (status === 401) return "Oturumunuz sona erdi.";
  if (status === 403) return "Bu işlem için şube yetkiniz yok.";
  if (status === 404) return action === "search" ? "Bu şubede barkodla eşleşen parça bulunamadı." :
    "Bu şubede kayıt bulunamadı veya erişiminiz değişti.";
  if (status === 409) return action === "product" ? "Bu SKU şubede zaten kayıtlı." :
    "Bu stok girişi farklı bilgilerle kaydedilmiş. Stok listesini kontrol edin.";
  if (status === 400) return action === "receipt"
    ? "Gramajlar sıfırdan büyük, en çok üç ondalıklı olmalı. Metal ağırlığı fiziksel ağırlığı aşamaz."
    : "SKU, ürün adı, kategori, milyem ve fiyat alanlarını kontrol edin.";
  return "Stok hizmetine ulaşılamadı. Tekrar deneyin.";
}

export function Inventory({ query }: { query: PanelQuery }) {
  const { branch } = usePanelBranch();
  const barcode = linkedBarcode(query, branch.id);
  const newProduct = Boolean(branchValue(query, branch.id, "islem", /^kart$/));
  return <InventoryDesk key={branch.id + ":" + (barcode ?? (newProduct ? "new-product" : "inventory"))} barcode={barcode} newProduct={newProduct} />;
}

function InventoryDesk({ barcode, newProduct }: { barcode?: string; newProduct: boolean }) {
  const { branch, expire, refreshSession } = usePanelBranch();
  const [editing, setEditing] = useState<Product>();
  const [tv, setTv] = useState<Record<string, boolean> | null>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loadState, setLoadState] = useState<"loading" | "ready" | "denied" | "error">("loading");
  const [active, setActive] = useState<Action>();
  const [draftForm, setDraftForm] = useDraftState<"product" | "receipt" | undefined>(`inventory.draftForm.${newProduct}`, newProduct ? "product" : undefined,
    v => !!v && ["product", "receipt"].includes(v));
  const [productId, setProductId] = useDraftState("inventory.productId", "");
  const [query, setQuery] = useDraftState(`inventory.query.${barcode}`, barcode ?? "");
  const [linkedPiece, setLinkedPiece] = useDraftState<string | undefined>(`inventory.result.${barcode}`, barcode,
    v => typeof v === "string" && stockBarcode.test(v));
  const [found, setFound] = useState<Piece>();
  const [label, setLabel] = useState<Piece>();
  const labelTrigger = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState<Notice>();
  const [searchMessage, setSearchMessage] = useState("");
  const [searchAttempt, setSearchAttempt] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const receiptAttempt = useRef<{ key: string; id: string } | null>(null);
  const base = `/api/panel/branches/${branch.id}/inventory`;

  useEffect(() => {
    if (!snapshot?.permissions.canWriteCatalog) return;
    const controller = new AbortController();
    fetch(base + "/tv", { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      setTv(await response.json());
    }).catch(() => { if (!controller.signal.aborted) setTv(null); });
    return () => controller.abort();
  }, [base, snapshot?.permissions.canWriteCatalog]);

  const load = useCallback(async (signal: AbortSignal) => {
    setLoadState("loading");
    try {
      const response = await fetch(base, {
        cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (signal.aborted) return;
      if (response.status === 401) return expire();
      if (response.status === 403 || response.status === 404) {
        setSnapshot(undefined);
        setLoadState("denied");
        refreshSession();
        return;
      }
      if (!response.ok) throw new Error("Inventory unavailable");
      const data: Snapshot = await response.json();
      if (signal.aborted) return;
      setSnapshot(data);
      setLoadState("ready");
    } catch {
      if (!signal.aborted) setLoadState("error");
    }
  }, [base, expire, refreshSession]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function perform<T>(action: Action, path: string, body?: object): Promise<T | undefined> {
    const signal = lifetime.current?.signal;
    if (!signal || active) return;
    setActive(action);
    if (action === "search") setSearchMessage("");
    else setNotice(undefined);
    function report(message: string) {
      if (action === "search") setSearchMessage(message);
      else setNotice({ text: message, error: true });
    }
    try {
      const response = await fetch(base + path, {
        cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      if (signal.aborted) return;
      if (!response.ok) {
        if (response.status === 401) expire();
        else report(errorText(response.status, action));
        return;
      }
      const data: T = await response.json();
      if (!signal.aborted) return data;
    } catch {
      if (!signal.aborted) report(errorText(503, action));
    } finally {
      if (!signal.aborted) setActive(undefined);
    }
  }

  async function createProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const product = await perform<Product>("product", "/products", {
      sku: formText(form, "sku"), name: formText(form, "name"), category: formText(form, "category"),
      fineness: Number(formText(form, "fineness")), salePriceTry: decimalInput(form, "salePrice"),
    });
    if (!product) return;
    setSnapshot((current) => current && { ...current, products: [...current.products, product] });
    setProductId(product.id);
    element.reset();
    setDraftForm(undefined);
    setNotice({ text: `${product.sku} kartı açıldı. Stok adedi 0.` });
  }

  async function receiveStock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const body = { productId: formText(form, "productId"),
      physicalGrams: decimalInput(form, "physical"), metalGrams: decimalInput(form, "metal") };
    const key = JSON.stringify(body);
    if (receiptAttempt.current?.key !== key) receiptAttempt.current = { key, id: crypto.randomUUID() };
    const piece = await perform<Piece>("receipt", "/pieces", { ...body, requestId: receiptAttempt.current.id });
    if (!piece) return;

    receiptAttempt.current = null;
    setSnapshot((current) => current && {
      ...current, pieces: [piece, ...current.pieces.filter(({ barcode }) => barcode !== piece.barcode)],
    });
    element.reset();
    setDraftForm(undefined);
    setFound(undefined);
    setLinkedPiece(undefined);
    setQuery("");
    setSearchMessage("");
    setNotice({ text: `${piece.barcode} stok girişi kaydedildi.` });
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearchAttempt(value => value + 1);
    const barcode = query.trim().toUpperCase();
    setLinkedPiece(undefined);
    setFound(undefined);
    if (!stockBarcode.test(barcode)) {
      setSearchMessage("Etiketteki barkod kodunu girin.");
      return;
    }

    const piece = await perform<Piece>("search", `/pieces/${barcode}`);
    if (!piece) return;
    setLinkedPiece(piece.barcode);
    setFound(piece);
    setSearchMessage("Barkodla eşleşen 1 parça bulundu.");
    if (!snapshot?.products.some(({ id }) => id === piece.productId) && lifetime.current) {
      void load(lifetime.current.signal);
    }
  }

  async function openLabel(barcode: string, trigger: HTMLButtonElement) {
    labelTrigger.current = trigger;
    const piece = await perform<Piece>("label", `/pieces/${barcode}/label`);
    if (piece) setLabel(piece);
  }

  if (loadState !== "ready" || !snapshot) {
    return (
      <section className={`${panel.surface} ${styles.state}`} aria-label="Stok durumu">
        {loadState === "loading" ? <p role="status">Stok yükleniyor…</p> :
          <PanelNotice role="alert"
            guidance={loadState === "denied" ? "Doğru şubede olduğunuzu kontrol edin. Gerekirse yöneticinizden erişim isteyin." : "Bağlantınızı kontrol edip Tekrar dene düğmesini kullanın."}>{loadState === "denied" ? "Bu şubenin stok bilgilerine erişiminiz yok." :
            "Stok hizmetine ulaşılamadı."}</PanelNotice>}
        {loadState === "error" && <button className={panel.secondaryButton} type="button"
          onClick={() => { if (lifetime.current) void load(lifetime.current.signal); }}>Tekrar dene</button>}
      </section>
    );
  }

  const { products, pieces, permissions } = snapshot;
  const productMap = new Map(products.map((item) => [item.id, item]));
  const counts = new Map<string, number>();
  for (const piece of pieces) {
    if (piece.available) counts.set(piece.productId, (counts.get(piece.productId) ?? 0) + 1);
  }
  const availableCount = pieces.filter((piece) => piece.available).length;
  const visiblePieces = found ? [found] : linkedPiece ? pieces.filter((piece) => piece.barcode === linkedPiece) :
    searchMessage ? [] : pieces;
  const toggle = (form: "product" | "receipt") => {
    setNotice(undefined);
    setDraftForm((current) => current === form ? undefined : form);
  };

  return (
    <div className={styles.workspace}>
      <nav className={styles.sections} aria-label="Stok bölümleri">
        <a className={panel.secondaryButton} href="#cards-title">Ürün kartlarına git</a>
        <a className={panel.secondaryButton} href="#pieces-title">Barkodla parça bul</a>
        {permissions.canWriteCatalog && <a className={panel.secondaryButton}
          href={`/tv/${encodeURIComponent(branch.slug)}`} target="_blank" rel="noopener">TV ekranını aç</a>}
      </nav>
      {tv === null && <PanelNotice className={styles.message} role="alert" guidance="Stok listesini yenileyin ve ürünün TV yayın seçimini kontrol edin.">TV yayın durumları alınamadı.</PanelNotice>}
      {editing && <TvEditor product={editing} count={counts.get(editing.id) ?? 0} onClose={enabled => {
        if (enabled !== undefined) {
          setTv(current => ({ ...current, [editing.id]: enabled }));
          setNotice({ text: editing.name + " için TV ayarları kaydedildi." });
        }
        setEditing(undefined);
      }} />}
      <section className={panel.surface} aria-labelledby="cards-title">
        <header className={panel.sectionBar}>
          <div className={panel.sectionTitle}>
            <h2 id="cards-title" tabIndex={-1}>Ürün kartları</h2>
            <span className={panel.counter}>{products.length} kart</span>
          </div>
          <div className={styles.actions}>
            {permissions.canWriteCatalog && <button className={panel.secondaryButton} type="button"
              aria-expanded={draftForm === "product"} disabled={Boolean(active)} onClick={() => toggle("product")}>Ürün kartı aç</button>}
            {permissions.canReceiveStock && <button className={panel.primaryButton} type="button"
              aria-expanded={draftForm === "receipt"} disabled={Boolean(active) || products.length === 0}
              onClick={() => toggle("receipt")}>Stok girişi</button>}
          </div>
        </header>
        {!permissions.canWriteCatalog && !permissions.canReceiveStock &&
          <p className={styles.state}>Bu şubede ürün ve stok bilgilerini görüntüleyebilirsiniz.</p>}
        {draftForm === "product" && permissions.canWriteCatalog && (
          <DraftForm draftKey="inventory.product" fields="sku name category fineness salePrice" className={styles.form} aria-label="Ürün kartı" onSubmit={createProduct}>
            <label>SKU<input name="sku" required maxLength={40} autoFocus /></label>
            <label>Ürün adı<input name="name" required maxLength={120} /></label>
            <label>Kategori<input name="category" required maxLength={60} /></label>
            <label>Milyem<input name="fineness" type="number" required min={1} max={1000} step={1} /></label>
            <label>Sabit satış fiyatı (TL)<input name="salePrice" inputMode="decimal" required maxLength={13} /></label>
            <button className={panel.primaryButton} type="submit" disabled={Boolean(active)}>
              {active === "product" ? "Kaydediliyor…" : "Kartı kaydet"}
            </button>
          </DraftForm>
        )}
        {draftForm === "receipt" && permissions.canReceiveStock && (
          <DraftForm draftKey="inventory.receipt" fields="physical metal" className={styles.form} aria-label="Tekil stok girişi" onSubmit={receiveStock}>
            <label>Ürün kartı<select name="productId" required value={productId} onChange={(event) => setProductId(event.target.value)}>
              <option value="">Kart seçin</option>
              {products.map(({ id, sku, name }) => <option key={id} value={id}>{sku} · {name}</option>)}
            </select></label>
            <label>Fiziksel ağırlık (g)<input name="physical" inputMode="decimal" required maxLength={13} /></label>
            <label>Metal ağırlığı (g)<input name="metal" inputMode="decimal" required maxLength={13} /></label>
            <button className={panel.primaryButton} type="submit" disabled={Boolean(active)}>
              {active === "receipt" ? "Kaydediliyor…" : "Parçayı stoka al"}
            </button>
          </DraftForm>
        )}
        {notice && <PanelNotice guidance="Parça kartındaki barkodu ve stok durumunu kontrol edin." className={`${styles.message} ${notice.error ? panel.error : ""}`}
          occurrence={notice} role={notice.error ? "alert" : "status"}>{notice.text}</PanelNotice>}
        <div className={`${panel.tableArea} ${styles.tableScroll}`} role="region" tabIndex={0} aria-labelledby="cards-title">
          <table className={panel.table} aria-labelledby="cards-title">
            <thead><tr><th scope="col">Ürün / SKU</th><th scope="col">Kategori</th><th scope="col">Ayar / milyem</th>
              <th scope="col" className={panel.numeric}>Sabit fiyat</th><th scope="col" className={panel.numeric}>Stok</th></tr></thead>
            <tbody>
              {products.map((product) => (
                <tr key={product.id}>
                  <th scope="row" className={styles.product}>{product.name}<code>{product.sku}</code>
                    {permissions.canWriteCatalog && <button type="button" className={panel.secondaryButton}
                      onClick={() => setEditing(product)} aria-label={product.name + " TV yayını"}>
                      {tv?.[product.id] ? (counts.get(product.id) ? "TV · Yayında" : "TV · Stok bekliyor") :
                        tv?.[product.id] === false ? "TV · Kapalı" : "TV yayını"}
                    </button>}
                  </th>
                  <td>{product.category}</td><td>{product.fineness} milyem</td>
                  <td className={panel.numeric}>{decimalText(product.salePriceTry, "TL")}</td>
                  <td className={panel.numeric}>{counts.get(product.id) ?? 0}</td>
                </tr>
              ))}
              {!products.length && <tr><td colSpan={5} className={panel.empty}>Henüz ürün kartı yok.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className={panel.surface} aria-labelledby="pieces-title">
        <header className={`${panel.sectionBar} ${styles.piecesHeader}`}>
          <div className={panel.sectionTitle}>
            <h2 id="pieces-title" tabIndex={-1}>Tekil parçalar</h2><span className={panel.counter} data-testid="stock-total">{availableCount} parça</span>
          </div>
          <form className={styles.search} aria-label="Barkod arama" onSubmit={search}>
            <label htmlFor="stock-barcode">Barkod</label>
            <input id="stock-barcode" type="search" autoComplete="off" spellCheck={false}
              placeholder="Kodu girin veya okutun" value={query} maxLength={16} readOnly={active === "search"}
              onChange={(event) => {
                setQuery(event.target.value);
                setLinkedPiece(undefined);
                setFound(undefined);
                setSearchMessage("");
              }} />
            <button className={panel.secondaryButton} type="submit" disabled={Boolean(active)}>Ara</button>
          </form>
        </header>
        {active === "search" && <p className={styles.message} role="status">Barkod aranıyor…</p>}
        {searchMessage && <PanelNotice className={styles.message} role={found ? "status" : "alert"}
          occurrence={searchAttempt} guidance="Etiketteki kodu ve seçili şubeyi kontrol edip barkodu yeniden okutun."
          action={{ label: "Barkod alanına git", run: () => document.getElementById("stock-barcode")?.focus() }}>
          {searchMessage}
        </PanelNotice>}
        {linkedPiece && !visiblePieces.length && <PanelNotice guidance="Liste filtrelerini temizleyip parçayı barkoduyla arayın." className={styles.message} role="alert">
          Bu şubede barkodla eşleşen parça bulunamadı.
        </PanelNotice>}
        <div className={`${panel.tableArea} ${styles.tableScroll}`} role="region" tabIndex={0} aria-labelledby="pieces-title">
          <table className={panel.table} aria-labelledby="pieces-title">
            <thead><tr><th scope="col">Ürün / Barkod</th><th scope="col" className={panel.numeric}>Fiziksel gram</th>
              <th scope="col" className={panel.numeric}>Metal gram</th><th scope="col" className={panel.numeric}>Has gram</th>
              {permissions.canWriteCatalog && <th scope="col" className={panel.rowAction}>Etiket</th>}</tr></thead>
            <tbody>
              {visiblePieces.map((piece) => (
                <tr key={piece.barcode}>
                  <th scope="row" className={styles.product}>{productMap.get(piece.productId)?.name ?? "Parça"}<code>{piece.barcode}</code>
                    {!piece.available && <span>{piece.custody ? { missing: "Sayımda eksik", in_transit: "Transferde", transferred: "Transfer edildi" }[piece.custody] : piece.supplierReturned ? "Tedarikçiye iade edildi" : "Satıldı"}</span>}</th>
                  <td className={panel.numeric}>{decimalText(piece.physicalGrams, "g")}</td>
                  <td className={panel.numeric}>{decimalText(piece.metalGrams, "g")}</td>
                  <td className={panel.numeric}>{decimalText(piece.fineGrams, "g")}</td>
                  {permissions.canWriteCatalog && <td className={panel.rowAction}>
                    <button className={panel.secondaryButton} disabled={Boolean(active)} type="button"
                      aria-label={`${piece.barcode} etiketini aç`} onClick={(event) => void openLabel(piece.barcode, event.currentTarget)}>Etiket</button>
                  </td>}
                </tr>
              ))}
              {!searchMessage && !pieces.length && <tr><td colSpan={permissions.canWriteCatalog ? 5 : 4}
                className={panel.empty}>Henüz fiziksel parça yok.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      {label && <StockLabel barcode={label.barcode} name={productMap.get(label.productId)?.name} onClose={() => {
        setLabel(undefined);
        labelTrigger.current?.focus();
      }} />}
    </div>
  );
}
