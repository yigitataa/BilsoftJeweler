# Panel uyarıları ve kur güncelliği

macOS 27.3 arm64 · .NET 10 · PostgreSQL 18.6 · Next.js 16.4.6 · Playwright 1.65.1 · Chromium 159.0.8154.6. Temel commit 6810afd. Testler geçici veritabanları ve sentetik fiyatlarla çalıştı. WEB-FLOW sırasında geçici tabloda yazım kısıtı uygulandı ve kaldırıldı. Vitrin ekran görüntüleri için kayan şerit has gram konumuna ilerletildi.

## Yayın öncesi gerekli

| Test ve kayıt | Beklenen | Gözlenen | Durum, çıkış, süre |
|---|---|---|---|
| [`P03-RATE[stale] 1366×768`](guide-desktop-2.log) | 422, kur kontrolü ve Escape | Kur okundu, Has Gram Altın odaklandı, %7 taslak korundu. Tekrar açılıp Escape ile kapandı. | Geçti 0 3.871 sn |
| [`P03-RATE[missing] 390×844`](guide-mobile-2.log) | 422, kur kontrolü ve çarpı | Kur okundu, odak ve taslak korundu. Tekrar açılıp çarpıyla kapandı. | Geçti 0 3.747 sn |
| [`PANEL-SALE[1366x768]`](sale-ui-2.log) | Barkoda dönüş, satış, iade, kapalı kasa reddi | Barkod odağı, satılmış parça yönlendirmesi ve kapalı kasada iki hareketin korunması doğrulandı. | Geçti 0 5.974 sn |
| [`WEB-FLOW`](flow-2.log) | Eski yanıt, yazım gecikmesi, toparlanma | TV ve vitrin 5265 v1 WAITING → STALE → 5355 v2 FRESH. İki veritabanı kaydı. | Geçti 0 27.842 sn |
| [`WEB-03`](web03-2.log) | Çevrimdışı 90 sn CHECKING | Vitrin 1 ms, TV 6 ms sapmayla CHECKING. | Geçti 0 13.995 sn |
| [`T13-FX[90s]`](pay90-1.log) | 409 ve sıfır yazım | rate_stale, on tablonun sayıları aynı. | Geçti 0 2.045 sn |
| [`T13-SALE[expiry]`](sale90-1.log) | Önizleme sonrası süresi dolan kur reddedilir | 200 önizleme, 409 rate_stale. İki stok hareketi korundu. | Geçti 0 2.155 sn |
| [`T13-SALE[25USD@34,1650TRY]`](sale-fresh-1.log) | Geçerli satış ve özgün kurla iade | 25 USD için 34,00 kur ve 850 TL korundu. | Geçti 0 2.204 sn |
| [`Birim testleri`](unit-1.log) | 30 örnek, 89/90 sn ve 4/5 sn dahil | 30 geçti. Parametreler ve süreler kayıtta. | Geçti 0 0.069 sn |
| [`Next.js`](notice-next-3.log) | Üretim derlemesi | Derleme tamamlandı. | Geçti 0 7.792 sn |
| [`.NET Release`](build-local-2.log) | Test projesi derlenir | 0 hata, 2 paket uyarısı. | Geçti 0 1.674 sn |

## Fiyat, bağlantı veya yetki değiştiğinde gerekli

| Test ve kayıt | Beklenen | Gözlenen | Durum, çıkış, süre |
|---|---|---|---|
| [`WEB-GOLD[retention]`](retention-3.log) | Geçersiz yanıtların ardından CHECKING | Son tutar korundu, tek ham kur kaldı. | Geçti 0 23.823 sn |
| [`WEB-GOLD[refresh]`](fresh-1.log) | Yeni yayın iki ekrana ulaşır | İki ham kur ve sürüm 2 doğrulandı. | Geçti 0 4.917 sn |
| [`WEB-04[reconnect]`](reconnect-1.log) | Yeniden bağlantıda güncel yayın | İki ekran sürüm 2 FRESH. | Geçti 0 14.604 sn |
| [`P03-CONFLICT`](conflict-1.log) | Eski kural sürümü reddedilir | 409, taslak korundu ve onayla v3 yazıldı. | Geçti 0 5.22 sn |
| [`T13-SALE[rate-change]`](fx-sale-1.log) | Değişen kurda satış reddi | 409 payment_quote_changed, satış oluşmadı. | Geçti 0 2.133 sn |
| [`PANEL-MARKET[1366x768]`](market-3.log) | Manuel süre, seçim ve şube ayrımı | TV ve vitrin fiyatları eşleşti, manuel süre ve şube kontrolü geçti. Karma kurlar geçici veritabanına ekildi. | Geçti 0 21.74 sn |
| [`PANEL-PRICES[1366x768]`](panel-2.log) | Boş, taze ve süresi dolmuş fiyat | UNAVAILABLE → FRESH → CHECKING. Bu koşu açılır pencere değişikliğinden önce yapıldı. | Geçti 0 19.545 sn |

## Uyumluluk ve ek güvence

| Test ve kayıt | Beklenen | Gözlenen | Durum, çıkış, süre |
|---|---|---|---|
| [`API-01 / API-02`](api-1.log) | Eski v1 sözleşmesi | 6 örnek geçti. v1 90 saniyede STALE döndürür. Panel ve TV ayrı piyasa uçlarını kullanır. | Geçti 0 1.584 sn |
| [`T13-FX[stale]`](fx-2.log) | 120 saniyelik kur reddi | 409 rate_stale, yazım yok. 90 saniye sınırına ek kontrol. | Geçti 0 2.01 sn |
| [`TypeScript`](notice-ts-2.log) | Tür uyumu | Derleyici hata bildirmedi. Son üretim derlemesi türleri tekrar doğruladı. | Geçti 0 2.109 sn |

## Bütün koşular ve denemeler

Her bağlantı tam komutu, ortamı, değişiklik kümesini, kanıt yolunu ve gerçek çıktıyı içerir. İlk panel ve piyasa çağrılarında ekran boyutu eksikti. İlk çevrimdışı deneme eski web derlemesiyle zaman aşımına uğradı. Sağlayıcı biçimi, kayan şeridin ekran görüntüsü zamanlaması ve satış uyarısının konumu için testler güncellendi. İlk PostgreSQL denemesinde paylaşımlı bellek erişimi engellendi. Otomatik inceleme sınırı nedeniyle başlatılamayan ek derlemenin süre ve çıkış kodu uygulanamaz. Yerel derleme başarılı oldu.

| Kayıt | Durum, çıkış, süre |
|---|---|
| [api-1](api-1.log) | Geçti 0 1.584 sn |
| [build-1](build-1.log) | Geçti 0 2.9 sn |
| [build-local-1](build-local-1.log) | Geçti 0 1.909 sn |
| [build-local-2](build-local-2.log) | Geçti 0 1.674 sn |
| [conflict-1](conflict-1.log) | Geçti 0 5.22 sn |
| [flow-1](flow-1.log) | Kaldı 1 54.69 sn |
| [flow-2](flow-2.log) | Geçti 0 27.842 sn |
| [fresh-1](fresh-1.log) | Geçti 0 4.917 sn |
| [fx-1](fx-1.log) | Bloke 77 0.933 sn |
| [fx-2](fx-2.log) | Geçti 0 2.01 sn |
| [fx-sale-1](fx-sale-1.log) | Geçti 0 2.133 sn |
| [guide-desktop-1](guide-desktop-1.log) | Geçti 0 4.965 sn |
| [guide-desktop-2](guide-desktop-2.log) | Geçti 0 3.871 sn |
| [guide-mobile-1](guide-mobile-1.log) | Geçti 0 4.676 sn |
| [guide-mobile-2](guide-mobile-2.log) | Geçti 0 3.747 sn |
| [market-1](market-1.log) | Kaldı 2 0.066 sn |
| [market-2](market-2.log) | Kaldı 1 14.018 sn |
| [market-3](market-3.log) | Geçti 0 21.74 sn |
| [next-1](next-1.log) | Geçti 0 3.726 sn |
| [notice-click-1](notice-click-1.log) | Geçti 0 6.888 sn |
| [notice-click-2](notice-click-2.log) | Geçti 0 3.315 sn |
| [notice-escape-1](notice-escape-1.log) | Geçti 0 6.909 sn |
| [notice-escape-2](notice-escape-2.log) | Geçti 0 3.596 sn |
| [notice-next-1](notice-next-1.log) | Geçti 0 11.92 sn |
| [notice-next-2](notice-next-2.log) | Geçti 0 9.368 sn |
| [notice-next-3](notice-next-3.log) | Geçti 0 7.792 sn |
| [notice-ts-1](notice-ts-1.log) | Geçti 0 2.463 sn |
| [notice-ts-2](notice-ts-2.log) | Geçti 0 2.109 sn |
| [panel-1](panel-1.log) | Kaldı 2 0.072 sn |
| [panel-2](panel-2.log) | Geçti 0 19.545 sn |
| [panel-rate-1](panel-rate-1.log) | Geçti 0 3.516 sn |
| [pay90-1](pay90-1.log) | Geçti 0 2.045 sn |
| [reconnect-1](reconnect-1.log) | Geçti 0 14.604 sn |
| [retention-1](retention-1.log) | Kaldı 1 12.74 sn |
| [retention-2](retention-2.log) | Kaldı 1 54.397 sn |
| [retention-3](retention-3.log) | Geçti 0 23.823 sn |
| [sale-fresh-1](sale-fresh-1.log) | Geçti 0 2.204 sn |
| [sale-ui-1](sale-ui-1.log) | Kaldı 1 12.378 sn |
| [sale-ui-2](sale-ui-2.log) | Geçti 0 5.974 sn |
| [sale90-1](sale90-1.log) | Geçti 0 2.155 sn |
| [unit-1](unit-1.log) | Geçti 0 0.069 sn |
| [web03-1](web03-1.log) | Kaldı 1 20.422 sn |
| [web03-2](web03-2.log) | Geçti 0 13.995 sn |
