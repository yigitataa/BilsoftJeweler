# Panel uyarılarının doğrulanması

Temel commit `1e605f8` ve panel uyarıları değişiklikleri. Gerçek Chromium, geçici PostgreSQL ve sentetik şube verileri kullanıldı. Her bağlantıda tam komut, ortam, süre, çıkış kodu ve gözlenen çıktı yer alır.

| Test ve koşu | Durum | Çıkış | Süre (sn) | Gözlem |
|---|---|---|---|---|
| [`PANEL-SALE[1366x768]` · sale-1](sale-1.log) | Kaldı | 1 | 6.18 | İlk koşuda pencere kapandıktan sonra sayfada bir uyarı kaldı. Beklenen sıfırdı. |
| [`PANEL-SALE[1366x768]` · sale-2](sale-2.log) | Geçti | 0 | 6.892 | Çarpı ve Escape sonrası metin kayboldu. Yeniden onayda pencere açıldı. |
| [`PANEL-SALE[1366x768]` · sale-3](sale-3.log) | Geçti | 0 | 8.882 | Aynı barkod uyarısı tekrar açıldı. Kasa yeni sekmede açıldı, sepet 1.250 TL kaldı. Çarpı ve Escape sonrası satır içinde mesaj kalmadı. |
| [`PANEL-STOCK[1366x768]` · stock-1](stock-1.log) | Geçti | 0 | 5.171 | Şube değişiminde önceki stok temizlendi ve bulunamayan barkod bildirildi. |
| [`PANEL-STOCK[1366x768]` · stock-2](stock-2.log) | Geçti | 0 | 7.327 | Uyarıdaki düğme stok barkoduna odaklandı ve sayfada hata metni kalmadı. |
| [`PANEL-CASH[1366x768]` · cash-1](cash-1.log) | Kaldı | 1 | 4.704 | Kasa ekranındaki dört toplamın tek satırda olması bekleniyordu. Üç sütunlu ortak stil nedeniyle iki satır oluştu. |
| [`PANEL-CASH[1366x768]` · cash-2](cash-2.log) | Geçti | 0 | 6.386 | Dört toplam tek satırda. Geçersiz açılış, sayım farkı, iptal ve kapanış doğrulandı. |
| [`PANEL-10[POS]` · pos-1](pos-1.log) | Geçti | 0 | 6.513 | POS ret uyarısı ve onay akışı geçti. Fiziksel kasa 2.000 TL kaldı. |
| [`PANEL-MARKET[1366x768]` · market-1](market-1.log) | Geçti | 0 | 19.653 | Eksik EUR, manuel fiyat süre sonu ve yeniden bağlanma doğrulandı. |
| [`P03-RATE[missing]` · mobile-1](mobile-1.log) | Geçti | 0 | 5.023 | 390×844 görünümde eksik fiyat uyarısı kapandı. Makas taslağı %7 kaldı. |
| [`P03-RATE[stale]` · desktop-1](desktop-1.log) | Geçti | 0 | 5.998 | 1366×768 görünümde kur uyarısı tekrar açıldı. Escape sonrası taslak %7 kaldı. |
| [`PANEL-14[1366x768,count]` · count-1](count-1.log) | Geçti | 0 | 6.399 | Tekrar sayım uyarısı ve ayrı stok onayı geçti. |
| [`PANEL-14[1366x768,transfer]` · transfer-1](transfer-1.log) | Geçti | 0 | 3.785 | Parça teslim edildiğinde sadece hedef şubede bulundu. |
| [`PANEL-14[1366x768,import]` · import-1](import-1.log) | Geçti | 0 | 4.828 | Önizleme yazım yapmadı, ikinci aktarım stok sayısını değiştirmedi. |
| [`PANEL-11[1366x768]` · documents-1](documents-1.log) | Geçti | 0 | 9.162 | Satış, ödeme fişi ve sentetik belge işlemleri geçti. |
| [`Next.js` · build-1](build-1.log) | Geçti | 0 | 9.374 | Panel üretim derlemesi tamamlandı. |
| [`Next.js` · build-2](build-2.log) | Geçti | 0 | 7.704 | Kasa düzenini içeren üretim derlemesi tamamlandı. |

## Uyarı kapsamı

Kaynak taramasında aşağıdaki dosyalarda ortak uyarı bileşeni kullanılıyor. Sayılar bileşen çağrılarıdır. Aynı çağrı farklı mesajları gösterebilir.

- [altin/gold-desk.tsx](../../../src/web/app/panel/altin/gold-desk.tsx) · 5
- [atolye/customer-orders.tsx](../../../src/web/app/panel/atolye/customer-orders.tsx) · 1
- [atolye/workshop-desk.tsx](../../../src/web/app/panel/atolye/workshop-desk.tsx) · 1
- [belgeler/document-settings.tsx](../../../src/web/app/panel/belgeler/document-settings.tsx) · 2
- [belgeler/e-documents.tsx](../../../src/web/app/panel/belgeler/e-documents.tsx) · 3
- [belgeler/receipt-preview.tsx](../../../src/web/app/panel/belgeler/receipt-preview.tsx) · 1
- [cari/accounts.tsx](../../../src/web/app/panel/cari/accounts.tsx) · 4
- [cari/fine-settlement.tsx](../../../src/web/app/panel/cari/fine-settlement.tsx) · 3
- [cari/purchase-documents.tsx](../../../src/web/app/panel/cari/purchase-documents.tsx) · 1
- [fiyatlar/market-management.tsx](../../../src/web/app/panel/fiyatlar/market-management.tsx) · 1
- [fiyatlar/price-rule.tsx](../../../src/web/app/panel/fiyatlar/price-rule.tsx) · 1
- [fiyatlar/prices.tsx](../../../src/web/app/panel/fiyatlar/prices.tsx) · 2
- [kasa/cash-register.tsx](../../../src/web/app/panel/kasa/cash-register.tsx) · 6
- [kullanicilar/user-directory.tsx](../../../src/web/app/panel/kullanicilar/user-directory.tsx) · 1
- [odemeler/payment-desk.tsx](../../../src/web/app/panel/odemeler/payment-desk.tsx) · 2
- [panel-session.tsx](../../../src/web/app/panel/panel-session.tsx) · 1
- [panel-sign-in.tsx](../../../src/web/app/panel/panel-sign-in.tsx) · 2
- [raporlar/reports.tsx](../../../src/web/app/panel/raporlar/reports.tsx) · 1
- [satis/quick-sale.tsx](../../../src/web/app/panel/satis/quick-sale.tsx) · 4
- [stok/inventory.tsx](../../../src/web/app/panel/stok/inventory.tsx) · 5
- [stok/tv-editor.tsx](../../../src/web/app/panel/stok/tv-editor.tsx) · 1
- [stok-islemleri/opening.tsx](../../../src/web/app/panel/stok-islemleri/opening.tsx) · 3
- [stok-islemleri/stock-count.tsx](../../../src/web/app/panel/stok-islemleri/stock-count.tsx) · 1
- [stok-islemleri/stock-operations.tsx](../../../src/web/app/panel/stok-islemleri/stock-operations.tsx) · 1
- [stok-islemleri/transfers.tsx](../../../src/web/app/panel/stok-islemleri/transfers.tsx) · 1
- [store-day.tsx](../../../src/web/app/panel/store-day.tsx) · 1
