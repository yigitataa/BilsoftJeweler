"use client";

import { useState } from "react";
import { formatGrams, previewProducts } from "../preview-data";
import styles from "../panel.module.css";

export function StockPreview() {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase("tr-TR");
  const products = previewProducts.filter(({ barcode, name }) =>
    barcode.toLowerCase().includes(needle) || name.toLocaleLowerCase("tr-TR").includes(needle),
  );

  return (
    <section className={styles.surface} aria-labelledby="inventory-title">
      <header className={styles.sectionBar}>
        <div className={styles.sectionTitle}>
          <h2 id="inventory-title">Stok listesi</h2>
          <span className={styles.counter} role="status">{products.length} ürün</span>
        </div>
        <div className={styles.searchField}>
          <label htmlFor="stock-search">Ürün ara</label>
          <input id="stock-search" type="search" value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Ürün adı veya barkod" />
        </div>
      </header>
      <table className={styles.table} aria-labelledby="inventory-title">
        <thead>
          <tr>
            <th scope="col">Ürün / Barkod</th>
            <th scope="col">Ayar</th>
            <th scope="col" className={styles.numeric}>Fiziksel gram</th>
            <th scope="col" className={styles.numeric}>Has gram</th>
            <th scope="col" className={styles.numeric}>Adet</th>
          </tr>
        </thead>
        <tbody>
          {products.map((product) => (
            <tr key={product.barcode}>
              <th scope="row" className={styles.product}>
                {product.name}<code>{product.barcode}</code>
              </th>
              <td>{product.fineness}</td>
              <td className={styles.numeric}>{formatGrams(product.physicalMg)}</td>
              <td className={styles.numeric}>{formatGrams(product.fineMg)}</td>
              <td className={styles.numeric}>1</td>
            </tr>
          ))}
          {products.length === 0 && (
            <tr>
              <td colSpan={5} className={styles.empty}>
                <strong>Sonuç bulunamadı</strong>
                <span>Başka bir ürün adı veya barkod deneyin.</span>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
