"use client";

import { useRef, useState, type FormEvent } from "react";
import { formatGrams, formatLira, previewProducts } from "../preview-data";
import styles from "../panel.module.css";

export function SalePreview() {
  const [barcodes, setBarcodes] = useState([previewProducts[0].barcode]);
  const [barcode, setBarcode] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [payment, setPayment] = useState("Nakit");
  const barcodeInput = useRef<HTMLInputElement>(null);
  const products = previewProducts.filter((product) => barcodes.includes(product.barcode));
  const metal = products.reduce((sum, product) => sum + product.metalCents, 0);
  const labor = products.reduce((sum, product) => sum + product.laborCents, 0);
  const total = metal + labor;

  function addBarcode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    const code = barcode.trim().toUpperCase();
    const product = previewProducts.find((item) => item.barcode === code);
    if (!code || !product || barcodes.includes(code)) {
      setError(!code ? "Barkod girin." : !product
        ? "Bu barkodla eşleşen örnek ürün bulunamadı." : "Bu örnek ürün zaten sepette.");
      barcodeInput.current?.focus();
      return;
    }
    setBarcodes((current) => [...current, code]);
    setBarcode("");
    setError("");
    setMessage(`${product.name} sepete eklendi.`);
    barcodeInput.current?.focus();
  }

  function removeProduct(code: string) {
    setBarcodes((current) => current.filter((item) => item !== code));
    setMessage("Örnek ürün sepetten çıkarıldı.");
    barcodeInput.current?.focus();
  }

  function clearCart() {
    setBarcodes([]);
    setMessage("Örnek sepet temizlendi.");
    barcodeInput.current?.focus();
  }

  return (
    <div className={styles.saleGrid}>
      <div className={styles.stack}>
        <form className={styles.scan} onSubmit={addBarcode}>
          <label htmlFor="preview-barcode">Ürün barkodu</label>
          <div className={styles.inputRow}>
            <div className={styles.scanField}>
              <span className={styles.barcodeIcon} aria-hidden="true" />
              <input
                id="preview-barcode"
                ref={barcodeInput}
                value={barcode}
                onChange={(event) => {
                  setBarcode(event.target.value);
                  setError("");
                }}
                aria-describedby={error ? "barcode-hint barcode-error" : "barcode-hint"}
                aria-invalid={Boolean(error)}
                autoComplete="off"
                spellCheck={false}
                placeholder="Okutun veya yazın"
              />
            </div>
            <button className={styles.primaryButton} type="submit">Sepete ekle</button>
          </div>
          <p className={styles.hint} id="barcode-hint">
            Örnek barkod <code>BK-D000002</code> <span aria-hidden="true">·</span> Eklemek için <kbd>Enter</kbd>
          </p>
          {error && <p className={styles.error} id="barcode-error" role="alert">{error}</p>}
          <span className={styles.visuallyHidden} role="status">{message}</span>
        </form>

        <section className={styles.surface} aria-labelledby="cart-title">
          <header className={styles.sectionBar}>
            <div className={styles.sectionTitle}>
              <h2 id="cart-title">Sepet</h2>
              <span className={styles.counter}>{products.length} ürün</span>
            </div>
            {products.length > 0 && (
              <button className={styles.textButton} type="button" onClick={clearCart}>Sepeti temizle</button>
            )}
          </header>
          <table className={styles.table} aria-labelledby="cart-title">
            <thead>
              <tr>
                <th scope="col">Ürün / Barkod</th>
                <th scope="col" className={styles.numeric}>Fiziksel gram</th>
                <th scope="col" className={styles.numeric}>Tutar</th>
                <th scope="col" className={styles.rowAction}><span className={styles.visuallyHidden}>İşlem</span></th>
              </tr>
            </thead>
            <tbody>
              {products.map((product) => (
                <tr key={product.barcode}>
                  <th scope="row" className={styles.product}>
                    {product.name}<code>{product.barcode}</code>
                  </th>
                  <td className={styles.numeric}>{formatGrams(product.physicalMg)}</td>
                  <td className={styles.numeric}>{formatLira(product.metalCents + product.laborCents)}</td>
                  <td className={styles.rowAction}>
                    <button className={styles.removeButton} type="button"
                      aria-label={`${product.name} ürününü çıkar`}
                      onClick={() => removeProduct(product.barcode)}>×</button>
                  </td>
                </tr>
              ))}
              {products.length === 0 && (
                <tr>
                  <td colSpan={4} className={styles.empty}>
                    <strong>Sepet boş</strong>
                    <span>Bir örnek barkod okutun veya yukarıdaki alana yazın.</span>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </div>

      <aside className={styles.stack} aria-label="Satış özeti">
        <section className={styles.surface} aria-labelledby="breakdown-title">
          <header className={styles.sectionBar}><h2 id="breakdown-title">Fiyat dökümü</h2></header>
          <dl className={styles.ledger}>
            <div><dt>Metal bedeli</dt><dd>{formatLira(metal)}</dd></div>
            <div><dt>İşçilik</dt><dd>{formatLira(labor)}</dd></div>
          </dl>
          <dl className={styles.total}>
            <div><dt>Sepet toplamı</dt><dd>{formatLira(total)}</dd></div>
          </dl>
        </section>

        <section className={styles.surface} aria-labelledby="payment-title">
          <header className={styles.sectionBar}><h2 id="payment-title">Ödeme özeti</h2></header>
          <div className={styles.payment}>
            <label htmlFor="preview-payment">Ödeme yöntemi</label>
            <select id="preview-payment" value={payment} onChange={(event) => setPayment(event.target.value)}>
              <option>Nakit</option>
              <option>Kart</option>
            </select>
            <dl className={styles.ledger}>
              <div><dt>{payment} tutarı</dt><dd>{formatLira(total)}</dd></div>
            </dl>
            <p className={styles.hint}>Bu önizlemede ödeme alınmaz.</p>
          </div>
        </section>
      </aside>
    </div>
  );
}
