"use client";

import { useDraftState, DraftForm } from "../panel-drafts";
import Link from "next/link";
import { decimalText } from "../decimal-text";
import styles from "../panel.module.css";
import { goldLink, stockLink } from "../record-links";
import { History } from "./job-forms";
import { formDecimal, formText, type Conversion, type Lot, type Product, type Write } from "./workshop-api";
import local from "./workshop.module.css";

export function DispatchForm({ lots, busy, write }: { lots: Lot[]; busy: boolean; write: Write }) {
  if (!lots.length) return <p>Gönderime uygun hurda partisi yok. <Link href="/panel/altin">Hurda ve Altın Kasası</Link></p>;
  return <DraftForm draftKey="conversion-forms.dispatch" fields="lot destination metalGrams holder note" className={local.grid} onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    write(event, `/lots/${formText(fields, "lot")}/dispatch`, {
      destination: formText(fields, "destination"), metalGrams: formDecimal(fields, "metalGrams"),
      holder: formText(fields, "holder"), note: formText(fields, "note"),
    });
  }}>
    <label>Kaynak hurda partisi<select name="lot" defaultValue="" required>
      <option value="">Parti seçin</option>
      {lots.map(({ receipt, remainingFineGrams }) => <option key={receipt.id} value={receipt.id}>
        {receipt.customerName} · {decimalText(remainingFineGrams, "has g")} · {receipt.fineness} milyem · {receipt.id}
      </option>)}
    </select></label>
    <label>Gönderim yeri<select name="destination"><option value="workshop">Atölye</option><option value="melting">Eritme</option></select></label>
    <label>Gönderilen metal gram<input name="metalGrams" inputMode="decimal" required /></label>
    <label>Teslim alan atölye / kişi<input name="holder" maxLength={120} required /></label>
    <label>Açıklama<input name="note" maxLength={240} required /></label>
    <div className={local.actions + " " + local.span}>
      <button className={styles.primaryButton} disabled={busy}>Hurda gönderimini kaydet</button>
    </div>
  </DraftForm>;
}

function ReceiveForm({ conversion, products, busy, write }: { conversion: Conversion; products: Product[]; busy: boolean; write: Write }) {
  const [rows, setRows] = useDraftState(`conversion-forms.rows.${conversion.id}`, [1],
    v => Array.isArray(v) && v.every(Number.isSafeInteger));
  const [sequence, setSequence] = useDraftState(`conversion-forms.sequence.${conversion.id}`, 2);
  if (!products.length) return <p>Dönen parçalar için <Link href="/panel/stok">Stok ekranında ürün kartı açın</Link>.</p>;
  return <DraftForm draftKey={`conversion-forms.receive.${conversion.id}`} fields="product-* physical-* metal-* labor loss reason note" className={styles.stack} onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    write(event, `/conversions/${conversion.id}/receive`, {
      pieces: rows.map(id => ({
        productId: formText(fields, `product-${id}`),
        physicalGrams: formDecimal(fields, `physical-${id}`),
        metalGrams: formDecimal(fields, `metal-${id}`),
      })),
      labor: formDecimal(fields, "labor"), lossFineGrams: formDecimal(fields, "loss"),
      lossReason: formText(fields, "reason") || null, note: formText(fields, "note"),
    });
  }}>
    {rows.map((id, index) => <fieldset key={id} className={local.piece}>
      <legend>Dönen parça {index + 1}</legend>
      <div className={local.grid}>
        <label>Ürün kartı<select name={`product-${id}`} required defaultValue="">
          <option value="">Ürün seçin</option>
          {products.map(product => <option key={product.id} value={product.id}>{product.sku} · {product.name} · {product.fineness} milyem</option>)}
        </select></label>
        <label>Fiziksel gram<input name={`physical-${id}`} inputMode="decimal" required /></label>
        <label>Metal gram<input name={`metal-${id}`} inputMode="decimal" required /></label>
        {rows.length > 1 && <div className={local.actions}><button className={styles.secondaryButton} type="button"
          onClick={() => setRows(rows.filter(row => row !== id))}>Parçayı kaldır</button></div>}
      </div>
    </fieldset>)}
    <div className={local.actions}><button className={styles.secondaryButton} type="button" disabled={rows.length >= 50}
      onClick={() => { setRows([...rows, sequence]); setSequence(sequence + 1); }}>Parça ekle</button></div>
    <div className={local.grid}>
      <label>İşçilik (TL)<input name="labor" inputMode="decimal" defaultValue="0,00" required /></label>
      <label>Fire (has g)<input name="loss" inputMode="decimal" defaultValue="0,000000" required /></label>
      <label>Fire gerekçesi<input name="reason" maxLength={240} /></label>
      <label>Teslim açıklaması<input name="note" maxLength={240} required /></label>
      <div className={local.actions + " " + local.span}><button className={styles.primaryButton} disabled={busy}>Dönen parçaları stoka al</button></div>
    </div>
  </DraftForm>;
}

export function ConversionDetails({ conversion, branch, products, canConvert, busy, write }: {
  conversion: Conversion; branch: string; products: Product[]; canConvert: boolean; busy: boolean; write: Write;
}) {
  const returned = conversion.return;
  return <div className={styles.stack}>
    <dl className={local.metrics}>
      <div><dt>Dönüşüm durumu</dt><dd>{returned ? "Stoka alındı" : "Atölyeden dönüş bekliyor"}</dd></div>
      <div><dt>Kaynak parti</dt><dd><Link href={goldLink(branch, conversion.lotId)}>{conversion.lotId}</Link></dd></div>
      <div><dt>Gönderilen</dt><dd>{decimalText(conversion.sentMetalGrams, "g metal")} · {decimalText(conversion.sentFineGrams, "has g")}</dd></div>
      <div><dt>Kaynakta elde kalan</dt><dd>{decimalText(conversion.remainingFineGrams, "has g")}</dd></div>
      <div><dt>Dönüşümde bekleyen</dt><dd>{decimalText(conversion.pendingFineGrams, "has g")}</dd></div>
      {returned && <>
        <div><dt>Stoka dönen</dt><dd>{decimalText(returned.returnedFineGrams, "has g")}</dd></div>
        <div><dt>Fire</dt><dd>{decimalText(returned.lossFineGrams, "has g")}{returned.lossReason && <> · {returned.lossReason}</>}</dd></div>
        <div><dt>İşçilik</dt><dd>{decimalText(returned.labor, "TL")}</dd></div>
      </>}
    </dl>
    <History events={returned ? [conversion.dispatch, returned.event] : [conversion.dispatch]} />
    {returned ? <div className={`${styles.tableArea} ${local.scroll}`} role="region" aria-label="Dönen stok parçaları tablosu" tabIndex={0}><table className={styles.table} aria-label="Dönen stok parçaları">
      <thead><tr><th>Barkod</th><th>Ürün</th><th>Fiziksel / metal</th><th>Milyem</th><th>Has gram</th></tr></thead>
      <tbody>{returned.pieces.map(piece => <tr key={piece.barcode}>
        <th scope="row"><Link href={stockLink(branch, piece.barcode)}>{piece.barcode}</Link></th><td>{piece.name}</td>
        <td>{decimalText(piece.physicalGrams, "g")} / {decimalText(piece.metalGrams, "g")}</td>
        <td>{piece.fineness}</td><td>{decimalText(piece.fineGrams, "has g")}</td>
      </tr>)}</tbody>
    </table></div> : canConvert && <ReceiveForm conversion={conversion} products={products} busy={busy} write={write} />}
  </div>;
}
