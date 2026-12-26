"use client";

import { recordId } from "../record-links";
import { useDraftState } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { DocumentDisclosure, IncomingDocument } from "../belgeler/e-documents";
import { decimalText } from "../decimal-text";
import panel from "../panel.module.css";
import { stockLink } from "../record-links";
import styles from "./accounts.module.css";

type Choice = { id: string; name: string };
type Product = Choice & { sku: string; fineness: number };
type State = "draft" | "approved" | "received" | "cancelled";
type LineInput = { productId: string; physicalGrams: string; metalGrams: string; cost: string };
type Line = LineInput & {
  id: string; productName: string; fineness: number; barcode: string | null; returned: boolean; available: boolean;
};
type Document = {
  id: string; revision: number; supplierId: string; status: State; cashAmount: string; total: string; lines: Line[];
};
type Summary = { id: string; supplierName: string; status: State; createdAt: string };
type Draft = { id: string; revision: number; supplierId: string; cashAmount: string; lines: (LineInput & { key: string })[] };
type Props = {
  branch: string; suppliers: Choice[]; products: Product[]; initialId?: string; canWrite: boolean;
  request: <T>(path: string, signal: AbortSignal, body?: object) => Promise<T>;
  refreshStatement: (supplier: string) => void;
};

const path = "/accounts/purchase-documents";
const statuses: Record<State, string> = { draft: "Taslak", approved: "Onaylandı", received: "Teslim alındı", cancelled: "İptal edildi" };
const messages: Record<string, string> = {
  invalid_document: "Gramajları ve tutarları kontrol edin. Nakit, belge toplamını aşamaz.",
  document_conflict: "Belge durumu değişti. İşleme devam etmek için belgeyi tekrar açın.",
  piece_unavailable: "Satılmış veya stokta olmayan parça tedarikçiye iade edilemez.",
  cash_not_open: "Nakitli alımı teslim almak için bugünün kasasını açın.",
  cash_closed: "Bugünün kasası kapalı.",
  previous_day_open: "Önceki iş gününün kasası açık.",
  "404": "Kayıt bu şubede bulunamadı.",
  "403": "Bu belgeyi değiştirme yetkiniz yok.",
};
const businessTime = new Intl.DateTimeFormat("tr-TR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Istanbul" });
const numberText = (value: string) => value.trim().replace(",", ".");

function draftFrom(document: Document): Draft {
  const { id, revision, supplierId, cashAmount, lines } = document;
  return { id, revision, supplierId, cashAmount, lines: lines.map(({ id: key, productId, physicalGrams, metalGrams, cost }) =>
    ({ key, productId, physicalGrams, metalGrams, cost })) };
}

function errorText(error: unknown) {
  return messages[error instanceof Error ? error.message : ""] ?? "Alış belgesi yüklenemedi veya kaydedilemedi. Tekrar deneyin.";
}

export function PurchaseDocuments({ branch, suppliers, products, canWrite, initialId, request, refreshStatement }: Props) {
  const [visible, setVisible] = useDraftState(`purchase-documents.visible.${initialId}`, Boolean(initialId));
  const [local, saveLocal] = useDraftState<Draft | undefined>(`purchase.edit.${initialId ?? "current"}`, undefined,
    v => !!v && recordId.test(v.id) && Number.isSafeInteger(v.revision) &&
      typeof v.supplierId === "string" && typeof v.cashAmount === "string" && Array.isArray(v.lines) &&
      v.lines.every(line => line && [line.key, line.productId, line.physicalGrams, line.metalGrams, line.cost].every(x => typeof x === "string")));
  const [last, select] = useDraftState("purchase.selected", "", v => recordId.test(v));
  const [restored] = useState(() => canWrite ? local : undefined);
  const [selectedId] = useState(restored ? (restored.revision ? restored.id : "") : initialId ?? last);
  const [documents, setDocuments] = useState<Summary[]>([]);
  const [document, setDocument] = useState<Document>();
  const [draft, setDraft] = useState<Draft>();
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const lifetime = useRef<AbortController | null>(null);
  const pending = useRef(false);

  const show = useCallback((value: Document) => {
    setDocument(value);
    setDraft(value.status === "draft" && canWrite ? draftFrom(value) : undefined);
    setDirty(false);
    saveLocal(undefined);
    if (!initialId) select(value.id);
  }, [canWrite, saveLocal, initialId, select]);

  const loadList = useCallback(async (signal: AbortSignal) => {
    const list = await request<Summary[]>(path, signal);
    if (!signal.aborted) setDocuments(list);
  }, [request]);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    lifetime.current = controller;
    async function load() {
      try {
        await loadList(controller.signal);
        if (selectedId) {
          const selected = await request<Document>(`${path}/${selectedId}`, controller.signal);
          if (controller.signal.aborted) return;
          if (!restored) show(selected);
          else {
            setDocument(selected);
            if (selected.revision !== restored.revision || selected.status !== "draft") {
              setError("Alış belgesi değişti. Yerel girişlerinizi kontrol edin. Güncel kaydı almak için Belgeyi yenile düğmesini kullanın.");
            }
          }
        }
        if (restored && canWrite && !controller.signal.aborted) {
          setDraft(restored);
          setDirty(true);
        }
      } catch (error) {
        if (!controller.signal.aborted) setError(errorText(error));
      }
    }
    pending.current = false;
    setBusy(true);
    void load().finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [selectedId, restored, canWrite, loadList, request, show, visible]);

  async function perform(resource: string, message?: string, body?: object, affectsStatement = false) {
    const signal = lifetime.current?.signal;
    if (!signal || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const value = await request<Document>(path + resource, signal, body);
      if (signal.aborted) return;
      show(value);
      if (message) setNotice(message);
      if (affectsStatement) refreshStatement(value.supplierId);
      if (body) await loadList(signal);
    } catch (error) {
      if (!signal.aborted) setError(errorText(error));
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  function create() {
    setDocument(undefined);
    edit({ id: crypto.randomUUID(), revision: 0, supplierId: "", cashAmount: "0", lines: [] });
    setError("");
    setNotice("");
  }

  function edit(next: Draft) {
    saveLocal(next);
    setDraft(next);
    setDirty(true);
  }

  const conflict = Boolean(draft && document && (draft.id !== document.id ||
    draft.revision !== document.revision || document.status !== "draft"));

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || conflict) return;
    const lines = draft.lines.map(({ productId, physicalGrams, metalGrams, cost }) => ({
      productId, physicalGrams: numberText(physicalGrams), metalGrams: numberText(metalGrams), cost: numberText(cost),
    }));
    void perform("", "Taslak kaydedildi.", {
      id: draft.id, supplierId: draft.supplierId, revision: draft.revision, cashAmount: numberText(draft.cashAmount), lines,
    });
  }

  const id = document?.id;
  const revision = document?.revision;

  return <section className={panel.surface} aria-labelledby="purchase-docs-title">
    <header className={panel.sectionBar}><h2 id="purchase-docs-title">Çok parçalı alış belgeleri</h2>
      {!visible && <button type="button" className={panel.secondaryButton} onClick={() => setVisible(true)}>Alış belgelerini aç</button>}
    </header>
    {visible && <div className={`${styles.body} ${panel.stack}`}>
      <div className={styles.formRow}>
        <label className={styles.field}>Alış belgesi
          <select disabled={busy} value={id ?? ""} onChange={(event) => {
            if (event.target.value) void perform(`/${event.target.value}`);
          }}>
            <option value="">Belge seçin</option>
            {documents.map((item) => <option key={item.id} value={item.id}>
              {item.supplierName} · {statuses[item.status]} · {businessTime.format(new Date(item.createdAt))}
            </option>)}
          </select>
        </label>
        {canWrite && <button type="button" className={panel.primaryButton} disabled={busy} onClick={create}>Yeni alış belgesi</button>}
        {id && <button type="button" disabled={busy} className={panel.secondaryButton}
          onClick={() => void perform(`/${id}`)}>Belgeyi yenile</button>}
      </div>
      {error && <PanelNotice guidance="Tedarikçi kartını ve alım belgesinin satırlarını kontrol edin."
        role="alert" className={panel.error}>{error}</PanelNotice>}
      {notice && <p role="status">{notice}</p>}
      {document && <p>Belge durumu <strong>{statuses[document.status]}</strong></p>}
      {draft && <form className={panel.stack} aria-label="Alış taslağı" onSubmit={save}>
        <fieldset className={styles.fields} disabled={busy}>
          <div className={styles.formRow}>
            <label className={styles.field}>Belge tedarikçisi
              <select required value={draft.supplierId} onChange={(event) => edit({ ...draft, supplierId: event.target.value })}>
                <option value="">Tedarikçi seçin</option>
                {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
              </select>
            </label>
            <label>Belgede ödenen nakit (TL)<input required inputMode="decimal" value={draft.cashAmount}
              onChange={(event) => edit({ ...draft, cashAmount: event.target.value })} /></label>
          </div>
          {draft.lines.map((line, index) => {
            const update = (change: Partial<LineInput>) =>
              edit({ ...draft, lines: draft.lines.map((item) => item.key === line.key ? { ...item, ...change } : item) });
            const product = products.find((item) => item.id === line.productId);
            return <fieldset key={line.key} className={`${styles.fields} ${styles.line}`} aria-label={`Alış satırı ${index + 1}`}>
              <legend>Parça {index + 1}</legend>
              <div className={styles.formRow}>
                <label className={styles.field}>Satır ürün kartı
                  <select required value={line.productId} onChange={(event) => update({ productId: event.target.value })}>
                    <option value="">Kart seçin</option>
                    {products.map((item) => <option key={item.id} value={item.id}>{item.sku} · {item.name}</option>)}
                  </select>
                </label>
                {product && <p>{product.fineness} milyem</p>}
                <label>Satır fiziksel gram<input required inputMode="decimal" value={line.physicalGrams}
                  onChange={(event) => update({ physicalGrams: event.target.value })} /></label>
                <label>Satır metal gram<input required inputMode="decimal" value={line.metalGrams}
                  onChange={(event) => update({ metalGrams: event.target.value })} /></label>
                <label>Satır alış maliyeti (TL)<input required inputMode="decimal" value={line.cost}
                  onChange={(event) => update({ cost: event.target.value })} /></label>
                <button type="button" className={panel.secondaryButton}
                  onClick={() => edit({ ...draft, lines: draft.lines.filter((item) => item.key !== line.key) })}>Satırı çıkar</button>
              </div>
            </fieldset>;
          })}
          <div className={styles.formRow}>
            <button type="button" className={panel.secondaryButton} disabled={draft.lines.length >= 100 || !products.length}
              onClick={() => edit({ ...draft, lines: [...draft.lines, {
                key: crypto.randomUUID(), productId: "", physicalGrams: "", metalGrams: "", cost: "",
              }] })}>Satır ekle</button>
            <button className={panel.primaryButton} type="submit" disabled={conflict}>Taslağı kaydet</button>
          </div>
        </fieldset>
      </form>}
      {document && !draft && <div className={`${panel.tableArea} ${styles.tableScroll}`} role="region" aria-label="Alış satırları tablosu" tabIndex={0}>
        <table className={panel.table} aria-label="Alış belgesi satırları">
          <thead><tr><th>Ürün / milyem</th><th>Fiziksel gram</th><th>Metal gram</th><th>Maliyet</th><th>Barkod</th><th>İşlem</th></tr></thead>
          <tbody>{document.lines.map((line) => <tr key={line.id}>
            <th scope="row">{line.productName} · {line.fineness} milyem</th>
            <td>{decimalText(line.physicalGrams, "g")}</td><td>{decimalText(line.metalGrams, "g")}</td>
            <td>{decimalText(line.cost, "TL")}</td>
            <td>{line.barcode ? <Link className={panel.recordLink} href={stockLink(branch, line.barcode)}>{line.barcode}</Link> : "—"}</td>
            <td>{line.returned ? "Tedarikçiye iade edildi" : canWrite && document.status === "received" && line.barcode &&
              (line.available ? <button type="button" disabled={busy} className={panel.secondaryButton}
                onClick={() => void perform(`/${id}/lines/${line.id}/return`, "Parça tedarikçiye iade edildi.", {}, true)}>
                Tedarikçiye iade et</button> : "Stokta yok")}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {canWrite && document?.status === "received" && <DocumentDisclosure key={document.id} label="Gelen e-belge">
        <IncomingDocument id={document.id} supplierId={document.supplierId} />
      </DocumentDisclosure>}
      {document && <p>Belge toplamı <strong>{decimalText(document.total, "TL")}</strong></p>}
      {canWrite && document && revision !== undefined && <div className={styles.formRow}>
        {document.status === "draft" && <button type="button" className={panel.primaryButton}
          disabled={busy || dirty || !document.lines.length}
          onClick={() => void perform(`/${id}/approve`, "Belge onaylandı. Teslim alınabilir.", { revision })}>Belgeyi onayla</button>}
        {document.status === "approved" && <button type="button" className={panel.primaryButton} disabled={busy}
          onClick={() => void perform(`/${id}/receive`, "Teslim alındı. Parçalar stoka işlendi.", { revision }, true)}>Teslim al</button>}
        {(document.status === "draft" || document.status === "approved") &&
          <button type="button" className={panel.secondaryButton} disabled={busy}
            onClick={() => void perform(`/${id}/cancel`, "Belge iptal edildi.", { revision })}>Belgeyi iptal et</button>}
      </div>}
    </div>}
  </section>;
}
