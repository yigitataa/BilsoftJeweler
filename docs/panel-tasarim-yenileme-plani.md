# Bilsoft Kuyumculuk tasarım yenileme planı

Yeni giriş ekranındaki sıcak koyu zemin, krem metin, altın vurgu ve elmas biçimli marka işareti günlük iş ekranlarına taşınacak. İlk etapta **Mağaza Özeti ve Hızlı Satış** ile ortak şablon doğrulanacak. Bu iki ekran, aynı tasarımın hem veri okumada hem barkodla hızlı işlem yaparken çalışıp çalışmadığını gösterecek.

**Kapsam.** Giriş ve oturum durumları, `/panel` kapsamındaki 13 ekran ve bu ekranlardan açılan formlar, detaylar ve önizlemeler. Şu anda yalnızca marka adını gösteren `/` için aynı dilde sade bir karşılama ve **Tezgâh paneline git** bağlantısı öneriyorum. **Vitrin ve TV kapsam dışı**. Bu sınır `/vitrin`, `/tv`, şubeli adresleri ve ortak fiyat ekranı bileşenini kapsar. Personelin kullandığı `/panel/fiyatlar` yenileme kapsamındadır.

## Mevcut tasarım ve aktarılacak öğeler

Giriş ekranı Avenir Next, Segoe UI ve sistem yazı tipi sırasını, sıcak koyu yüzeyleri ve altın odak halkasını kullanıyor. Panel aynı yazı tipi ailesine ve benzer bir elmas işaretine sahip. Ortak panel kabuğu şu anda açık mineral zemin ve daha soluk altın tonları kullanıyor. Fiş ve etiket önizlemelerinde ayrıca sabit renkler ve baskı kuralları bulunuyor. Bu yüzden geçiş, ortak panel stilleri ve modüllerin yerel stilleri üzerinden yapılacak. [Giriş stilleri](../src/web/app/panel/panel-sign-in.module.css) · [Panel stilleri](../src/web/app/panel/panel.module.css) · [Fiş stilleri](../src/web/app/panel/belgeler/documents.module.css) · [Etiket stilleri](../src/web/app/panel/stok/stock.module.css)

| Öğe | İş ekranlarında uygulama |
| --- | --- |
| Renk ve yüzey | Girişteki `#0c0b09` ve `#fbf4e8` ana renkleri temel alınır. Menü, çalışma yüzeyi ve giriş alanları sıcak koyu tonlarla birbirinden ayrılır. Altın vurgu birincil eylem, seçili menü öğesi ve klavye odağında kullanılır. Başarı, uyarı ve hata renkleri metinle birlikte gösterilir. |
| Marka ve tipografi | Aynı elmas işareti girişte ve panel menüsünde ortak bileşenden gelir. Ekran ve bölüm başlıkları ortak bir ölçeğe oturur. TL, döviz ve gram sütunları sağa hizalanır ve eşit genişlikli rakamlar kullanır. Her birim ve mevcut ondalık hassasiyeti görünür kalır. |
| Menü ve çalışma alanı | Masaüstünde mevcut sol menü, şube seçimi ve çıkış birlikte erişilebilir kalır. Linkler günlük işlemler, stok ve tedarik, raporlama ve ayarlar altında gruplanır. Dar ekranda açılır menü ve görünür şube bilgisi kullanılır. Seçili sayfa ve klavye odağı ayırt edilir. |
| Bileşenler | Sayfa başlığı, filtre alanı, tablo, form alanı, düğme, durum mesajı ve onay penceresi için ortak görsel kurallar uygulanır. Yükleniyor, boş, hata, yetkisiz ve işlem sürüyor durumlarının her birinde kullanıcı ne olduğunu ve varsa hangi adımı atabileceğini görür. |
| Hareket ve baskı | Hareketli altın arka plan giriş ekranına ait kalır. İş ekranları kısa, işlevsel geçişler kullanır ve azaltılmış hareket tercihini izler. Fiş ve Code 128 etiket önizlemesinin çevresi panel temasına uyarlanır, baskı yüzeyi açık ve okunabilir kalır. |

Tema değişkenleri giriş ve panelin kendi kapsayıcılarında uygulanacak. Ana sayfa kapsamına alınırsa kendi kapsayıcısı aynı değerleri kullanacak. Gezinme, şube seçimi ve oturum akışı mevcut `PanelSession` ve `PanelNav` üzerinden işleyecek. Yayım her etap için ayrı, geri alınabilir değişikliklerle yapılabilecek. [Oturum ve şube seçimi](../src/web/app/panel/panel-session.tsx) · [Panel menüsü](../src/web/app/panel/panel-nav.tsx) · [TV ve vitrin yönlendirmesi](<../src/web/app/[screen]/[[...store]]/page.tsx>)

## Uygulama sırası

| Etap | Ekranlar ve iş | Tamamlanma ölçütü | Ön tahmin |
| --- | --- | --- | --- |
| 0 · Referans | Yenilenen girişin ve eski panelin ekran görüntülerini iki şubeli sentetik mağazada kaydet. Dolu, boş, geciken ve hatalı ekran örneklerini belirle. | Giriş, Mağaza Özeti ve Hızlı Satış için aynı verilerle karşılaştırılabilir başlangıç görüntüleri hazır. | 1 gün |
| 1 · Ortak şablon ve pilot | Giriş durumları, ortak tema ve menü, Mağaza Özeti `/panel`, Hızlı Satış `/panel/satis`. | Özet doğru şubenin raporunu açar. Barkod alanı klavyeyle kullanılabilir. Sepet, toplam, ödeme ve onay masaüstünde kolayca izlenir. Dar ekranda ana eylem ve hatalar erişilebilir. | 2–3 gün |
| 2 · Kasa, ödeme ve stok | Kasa `/panel/kasa`, Döviz ve POS `/panel/odemeler`, Stok `/panel/stok`, Stok İşlemleri `/panel/stok-islemleri`. | TL nakit, POS, USD ve EUR ayırt edilir. Kasa fark onayı, barkod ve etiket, sayım, transfer ve CSV önizleme mevcut sonuçları verir. | 2–3 gün |
| 3 · Cari, hurda ve atölye | Cari Hesaplar `/panel/cari`, Hurda ve Altın Kasası `/panel/altin`, Emanet ve Atölye `/panel/atolye`. | TL borcu ve has gram bakiyesi birimleriyle okunur. Tahsilat, tedarikçi alımı, takas, emanet, tamir ve özel siparişlerde işlem durumu ile ilgili kayıt görünür. | 2–3 gün |
| 4 · Rapor, fiyat ve yönetim | Raporlar `/panel/raporlar`, Fiyatlar `/panel/fiyatlar`, Belge Ayarları `/panel/belgeler`, Kullanıcılar `/panel/kullanicilar`, satış ve cari içinden açılan fiş ve belge önizlemeleri. | Rapor filtreleri, kaynak bağlantıları, fiyat kaynağı ve güncelliği okunur. Rol görünürlüğü, e-belge durumları, fiş düzeni ve baskı davranışı doğrulanır. | 2–3 gün |
| 5 · Son geçiş | Önerilen `/` karşılama ekranı, modüller arası görsel tutarlılık, klavye ve dar ekran, baskı ve kapsam sınırı. | Tüm panel yolları kabul listesinden geçer. Tarayıcı koşuları ve öncesi/sonrası kanıtları kaydedilir. Vitrin ve TV için stil yalıtımı doğrulanır. | 1–2 gün |

Toplam ön tahmin **10–15 iş günü**. Bu aralık tek geliştiriciyle, mevcut Next.js ve CSS Modules yapısı üzerinde, etapların sırayla uygulanması varsayımına dayanır. İlk pilot incelemesinden sonra kalan süre güncellenir.

## Kabul ölçütleri

- **Okunabilirlik ve yerleşim.** En az 1366×768 ve 1920×1080 masaüstü, 390×844 dar ekran. Sayfanın tamamında yatay taşma oluşmaz. Çok sütunlu tablolar gerektiğinde kendi alanında kayar. Uzun ürün ve cari adları, Türkçe karakterler ve yüksek tutarlar okunur. Normal metin için 4,5:1, büyük metin ve gerekli arayüz sınırları için 3:1 kontrast hedeflenir.
- **Klavye ve durumlar.** Giriş, şube seçimi, menü, barkod, form, onay ve iptal klavyeyle tamamlanabilir. Odak görünür. Diyalog kapandığında odak açan denetime döner. Bağlantı hatası boş veri durumundan ayırt edilir. Hareket azaltma tercihi girişte ve panelde kontrol edilir.
- **Mağaza işlemleri.** Barkodla satış, tam iade ve kasa kapanışı mevcut stok ve kayıt tutarlarını verir. Günlük özetten rapora geçişte şube, dönem ve kaynak kayıt doğru kalır. Şube değişimi ve yetki durumları iki şube ve mevcut rol senaryolarıyla doğrulanır.
- **Belge ve etiket.** Satış ve cari fişlerinin baskı ölçüsü, kayıtlı tutarları ve Code 128 etiketinin ölçüsü korunur. Mevcut tarayıcı kontrollerine ek olarak, erişim varsa fiziksel yazıcı ve okuyucuyla örnek doğrulanır ve ayrı kaydedilir.
- **Vitrin ve TV yalıtımı.** Panel tema değişkenleri ortak köke veya fiyat ekranının kapsayıcısına eklenmez. Sabit sentetik yayınla yatay ve dikey fiyat ekranları aynı içerik ve yerleşimi verir. Bu kontrol yalnızca panel çalışmasının yansımalarını ölçer.

## Uygulamaya geçildiğinde çalıştırılacak kontroller

İlk karşılaştırma için iki şubeli, 119 günlük sentetik mağazayla başlanır. `RETAIL-UI-01`–`RETAIL-UI-10` senaryoları dolu ekranları ve çapraz modül geçişlerini kapsar. [Dolu mağaza ve manuel senaryolar](verification/retail-demo.md)

| Etap | Öncelikli mevcut kontroller |
| --- | --- |
| Giriş ve pilot | `PANEL-LOGIN[1440x900]`, `PANEL-LOGIN[390x844]`, `P03-BRANCHES`, `P03-EXPIRY`, `PANEL-09B-SUMMARY[states]`, `PANEL-SALE[1366x768]`, `PANEL-SALE[1920x1080]` |
| Kasa, ödeme ve stok | `PANEL-CASH[1366x768]`, `PANEL-STOCK[1366x768]`, `PANEL-10[mixed]`, `PANEL-10[POS]`, `PANEL-14[1366x768,count]`, `PANEL-14[1366x768,transfer]`, `PANEL-14[1366x768,import]` |
| Cari, hurda ve atölye | `PANEL-ACCOUNTS[1366x768]`, `PANEL-GOLD-PURCHASE[1366x768]`, `PANEL-GOLD-TRADE[1366x768]`, `PANEL-10[cash]`, `PANEL-10[gold]`, `PANEL-13[1366x768]` |
| Rapor, fiyat ve yönetim | `PANEL-12-RECONCILE[1366x768]`, `PANEL-12[states,branch-2]`, `PANEL-PRICES[1366x768]`, `PANEL-11[1366x768]`, `PANEL-ROLES[1366x768]` |
| Son geçiş | Ortak CI koşucusu, `S-01[web-home]`, `WEB-05[16x9]`, `WEB-05[9x16]` ve dar ekran, klavye, kontrast ve baskı için manuel görsel kabul. |

Her bir tarayıcı senaryosu için proje kökünden aşağıdaki biçimde çağrı yapılır. Senaryo ve tekrar değiştiğinde ayrı kanıt yolu kullanılır. [Test kataloğu](verification/catalog.md) · [Tarayıcı koşucusu](../tests/e2e/run_price_screens.py) · [Ortak doğrulama](../README.md#yerel-ve-ci-doğrulaması)

```sh
python3 -B tests/e2e/run_price_screens.py 'PANEL-SALE[1366x768]' \
  --evidence 'artifacts/panel-tasarim/attempt-1/browser/PANEL-SALE[1366x768]' \
  --report 'artifacts/panel-tasarim/attempt-1/playwright/PANEL-SALE[1366x768].json'
```

Bu belge hazırlanırken ekran uygulaması yapılmadı. Yukarıdaki uygulama ve görsel kabul kontrollerinin durumu **Çalıştırılmadı**. Çıkış kodu ve süre uygulanamaz.
