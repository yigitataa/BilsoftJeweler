"use client";

import { usePrivateDraft } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { decimalText } from "../decimal-text";
import { usePanelBranch } from "../panel-session";
import panel from "../panel.module.css";
import styles from "./ops.module.css";
import { messages, StockError, useStockOperation, type Access, type FileKind, type OpeningFiles, type OpeningPreview } from "./stock-ops-api";

const templates: { kind: FileKind; label: string; file: string }[] = [
  { kind: "products", label: "Ürün kartları", file: "urunler.csv" },
  { kind: "pieces", label: "Tekil stok", file: "parcalar.csv" },
  { kind: "cash", label: "Kasa açılışı", file: "kasa.csv" },
  { kind: "accounts", label: "Cari açılışlar", file: "cariler.csv" },
];
const rowStatus: Record<string, string> = { new: "Yeni", matched: "Eşleşen", duplicate: "Mükerrer", invalid: "Hatalı" };
const kindLabel = (kind: string) => templates.find(item => item.kind === kind)?.label ?? "Paket";
const example = (name: string) => `/ornekler/acilis/${name}`;

export function OpeningDesk({ access }: { access: Access }) {
  const { branch } = usePanelBranch();
  const { request, run, busy, notice, setNotice } = useStockOperation();
  const [files, saveFiles] = usePrivateDraft<Record<string, File>>("opening.files");
  const [upload, setUpload] = useState<OpeningFiles>();
  const [preview, setPreview] = useState<OpeningPreview>();
  const canApply = preview && upload && !preview.packageId && preview.rows.every(row => row.status === "new" || row.status === "matched");

  const invalidRows = preview?.rows.filter(row => row.status === "invalid" || row.status === "duplicate") ?? [];

  function read(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void run(async signal => {
      const files: OpeningFiles = {};
      let size = 0;
      for (const template of templates) {
        const file = fields.get(template.kind);
        if (file instanceof File && file.size) {
          size += file.size;
          if (size > 128_000) throw new StockError("invalid_input");
          try { files[template.kind] = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
          catch { throw new StockError("invalid_csv"); }
        }
      }
      const result = await request<OpeningPreview>("/opening/preview", signal, files);
      setUpload(files);
      setPreview(result);
      if (result.packageId) setNotice({ text: "Bu paket daha önce aktarıldı. Kayıtlar aynı kaldı." });
    });
  }

  function confirmed() {
    if (!canApply) return;
    void run(async signal => {
      const saved = await request<OpeningPreview>("/opening/apply", signal, { files: upload, token: preview.token });
      saveFiles(undefined);
      setPreview(saved);
      setNotice({ text: "Açılış aktarımı kaydedildi." });
    }, error => {
      if (error instanceof StockError && error.detail && typeof error.detail === "object" && "token" in error.detail)
        setPreview(error.detail as OpeningPreview);
    });
  }

  if (!access.canImport) return <PanelNotice guidance="İşletme yöneticisinden bu şube için açılış aktarımı yetkisi isteyin."
    role="alert" className={panel.error}>Bu şubede açılış aktarımı için yetkiniz yok.</PanelNotice>;
  return <div className={panel.stack}>
    {notice && <PanelNotice guidance="Aktarım önizlemesindeki hatalı satırları düzeltip dosyayı yeniden seçin."
      occurrence={notice} role={notice.error ? "alert" : "status"} className={notice.error ? panel.error : undefined}>{notice.text}</PanelNotice>}
    <section className={panel.surface}>
      <header className={panel.sectionBar}><h2>CSV paketi</h2></header>
      <div className={styles.body}>
        <p>Hedef şube <strong>{branch.slug}</strong>. Dosyalar UTF-8, sütun ayıracı noktalı virgül ve ondalık ayıracı virgül olmalıdır. Binlik ayıracı kullanmayın.</p>
        <form className={panel.stack} onSubmit={read} onChange={() => { setPreview(undefined); setUpload(undefined); setNotice(undefined); }}>
          <div className={styles.fields}>{templates.map(template => <div className={styles.upload} key={template.kind}>
            <label>{template.label}<input type="file" name={template.kind}
              ref={input => {
                const file = files?.[template.kind];
                if (input && file && !input.files?.length) {
                  const transfer = new DataTransfer();
                  transfer.items.add(file);
                  input.files = transfer.files;
                }
              }}
              onChange={event => {
                const selected = { ...files };
                const file = event.currentTarget.files?.[0];
                if (file) selected[template.kind] = file;
                else delete selected[template.kind];
                saveFiles(selected);
              }} accept=".csv,text/csv" disabled={busy} /></label>
            <a href={example(template.file)} download>{template.label} CSV örneği</a>
          </div>)}</div>
          <div className={styles.menu}><button className={panel.primaryButton} disabled={busy}>Aktarımı önizle</button></div>
        </form>
      </div>
    </section>
    {preview && <section className={panel.surface} aria-label="Aktarım önizlemesi">
      <header className={panel.sectionBar}><h2>{preview.packageId ? "Kaydedilmiş açılış paketi" : "Aktarım önizlemesi"}</h2></header>
      <div className={styles.body}>
        <p>Hedef {branch.slug} · Kasa iş günü {preview.businessDate.split("-").reverse().join(".")}</p>
        {preview.packageId && <p>Paket referansı {preview.packageId}</p>}
        <dl className={styles.metrics}>
          <div><dt>Ürün kartı</dt><dd>{preview.totals.products}</dd></div>
          <div><dt>Tekil parça</dt><dd>{preview.totals.pieces}</dd></div>
          <div><dt>Fiziksel gram</dt><dd>{decimalText(preview.totals.physicalGrams, "g")}</dd></div>
          <div><dt>Metal gram</dt><dd>{decimalText(preview.totals.metalGrams, "g")}</dd></div>
          <div><dt>Has gram</dt><dd>{decimalText(preview.totals.fineGrams, "has g")}</dd></div>
          <div><dt>Kasa açılışı</dt><dd>{decimalText(preview.totals.cashTry, "TL")}</dd></div>
          <div><dt>Müşteri TL</dt><dd>{decimalText(preview.totals.customerTry, "TL")}</dd></div>
          <div><dt>Tedarikçi TL</dt><dd>{decimalText(preview.totals.supplierTry, "TL")}</dd></div>
          <div><dt>Müşteri has gram</dt><dd>{decimalText(preview.totals.customerFineGrams, "has g")}</dd></div>
          <div><dt>Tedarikçi has gram</dt><dd>{decimalText(preview.totals.supplierFineGrams, "has g")}</dd></div>
        </dl>
        <details className={styles.record}><summary>Sütun eşleşmeleri</summary>
          <ul>{preview.columns.map(map => <li key={map.kind}>{kindLabel(map.kind)} · {map.fields.map(item => `${item.column}. sütun ${item.field}`).join(" · ")}</li>)}</ul>
        </details>
        {invalidRows.length > 0 && !preview.packageId && <PanelNotice id="opening-errors" role="alert"
          occurrence={preview}
          guidance="Dosyada aşağıdaki satırları düzeltin. Yinelenen kayıtları kaldırıp dosyayı yeniden yükleyin."
          steps={invalidRows.map(row => {
            const location = row.line > 0 ? ` · Satır ${row.line}` : "";
            return kindLabel(row.kind) + location + " · " + (row.problem ? messages[row.problem] : rowStatus[row.status]);
          })}
          action={{ label: "Aktarım satırlarına git", run: () => document.getElementById("opening-rows")?.focus() }}>
          {invalidRows.length} satır kontrol gerektiriyor.
        </PanelNotice>}
        <div id="opening-rows" className={panel.tableArea} role="region" aria-label="Aktarım satırları tablosu" tabIndex={0}><table className={panel.table} aria-label="Aktarım satırları">
          <thead><tr><th>Dosya / satır</th><th>Kaynak / alanlar</th><th>Durum</th><th>Açıklama</th></tr></thead>
          <tbody>{preview.rows.map((row, index) => <tr key={`${row.kind}/${row.line}/${index}`}>
            <th scope="row">{kindLabel(row.kind)} {row.line || ""}</th>
            <td>{row.sourceKey}{row.values.length > 0 && <><br />{row.values.join(" · ")}</>}</td>
            <td>{rowStatus[row.status]}</td><td>{row.problem && messages[row.problem]}</td>
          </tr>)}</tbody>
        </table></div>
        {preview.packageId ? <div className={styles.menu}><Link href="/panel/stok">Stoku aç</Link>
          <Link href="/panel/kasa">Kasayı aç</Link><Link href="/panel/cari">Cari hesapları aç</Link></div> :
          <div className={styles.menu}><button type="button" className={panel.primaryButton} disabled={!canApply || busy}
            aria-describedby={invalidRows.length ? "opening-errors" : undefined} onClick={confirmed}>Açılışı onayla ve kaydet</button></div>}
      </div>
    </section>}
  </div>;
}
