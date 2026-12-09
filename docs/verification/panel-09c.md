# 09C · Çok parçalı alış ve barkodlu satış

09B manuel kabulü kullanıcı bildirimiyle **Geçti**. [09B kabul kaydı](panel-09b.md#manuel-kabul)

## İşlevler

| İşlev | Girdi | Çıktı ve hata davranışı | Test |
| --- | --- | --- | --- |
| [Alış belgesi API](../../src/api/Accounts/PurchaseDocumentEndpoints.cs) · [Taslak formu](../../src/web/app/panel/cari/purchase-documents.tsx) | Şube, belge kimliği ve revizyonu, tedarikçi, ürün kartları, fiziksel/metal gram, maliyet ve ödenen nakit. Milyem ürün kartından gelir. | Taslakta satırlar düzenlenir, onaydan sonra teslim alınabilir. Taslak veya onaylı belge iptal edilebilir. Geçersiz gramaj/tutar 400, başka şube veya ürün 404, eski revizyon veya geçersiz durum 409. | `T12-PURCHASE[4]`, `T12-PURCHASE[cancel]`, `T12-AUTH`, `PANEL-09C-DAY[*]` |
| [Teslim alma](../../src/api/Accounts/PurchaseDocumentStore.cs) · [Cari ve kasa kaydı](../../src/api/Accounts/AccountStore.cs) | Onaylı belge. Pozitif nakit için bugünün açık kasası. | Her parçanın benzersiz barkodu ve stok girişi, tek alış başlığı, varsa kasa çıkışı ve kalan borç aynı işlemde yazılır. Tekrar aynı belgeyi 200 ile döndürür. Kapalı kasa 409, depo hatası 503 ve tam geri alma. | `T12-PURCHASE[4]`, `T12-PURCHASE[cash]`, `T12-ROLLBACK[purchase]` |
| [Tedarikçiye parça iadesi](../../src/api/Accounts/PurchaseDocumentStore.cs) · [Stok](../../src/api/Inventory/InventoryStore.cs) | Teslim edilmiş belgenin fiziksel parça satırı. | İade stoktan düşer, satır maliyeti tedarikçi ekstresinde alacak yazılır. Vadeli örnekte mevcut borç 800,00 TL azalır. İade tutarı kalan borcu aşarsa fark tedarikçiden alacak olarak görünür. Satılmış parça 409, başka şube 404, yeniden deneme aynı sonucu 200 ile verir. | `T12-PURCHASE[return]`, `T12-MIGRATION[existing]`, `PANEL-09C-PURCHASE[return]` |
| [Satış sepeti API](../../src/api/Sales/SaleEndpoints.cs) · [Satış işlemi](../../src/api/Sales/SaleStore.cs) · [Hızlı Satış](../../src/web/app/panel/satis/quick-sale.tsx) | Benzersiz barkodlar, satır başına sabit fiyat onayı, işlem UUID’si, varsa müşteri ve alınan TL nakit. | Tek satış başlığı, parça başına bir satış satırı ve stok çıkışı, varsa tek nakit tahsilatı ve cari borç. Yinelenen barkod 400. Fiyat veya stok uyuşmazlığı 409 ve bütün sepet reddedilir. Aynı içerik ve UUID tekrarında özgün satış 200. Karışan iki sepet tek şube kasa kilidinde sıralanır. | `T12-SALE[*]`, `T12-ROLLBACK[sale]`, `PANEL-09C-DAY[*]` |
| [Satış detayı ve tam iade](../../src/api/Sales/SaleStore.cs) · [Mağaza Özeti](../../src/api/Management/StoreDayStore.cs) | Şube ve satış kimliği, iade yetkisi, tam iadede açık kasa. | Özet satış ve iadeyi başlık başına bir kez sayar. Detayda bütün satırlar, tutarlar ve kasa hareketi. Tam iadede her parça bir kez stoka döner. Fiilî tahsilat tek hareket olarak iade edilir, kalan cari borca ters kayıt yazılır. Çift iade ve kapalı kasa 409, ara hata 503 ve tam geri alma. | `T12-SALE[basket]`, `T12-SALE[credit]`, `T12-ROLLBACK[refund]`, `PANEL-09C-DAY[*]` |
| [012 migration](../../db/migrations/012_purchase_documents_and_sale_baskets.sql) | Boş veritabanında 001–012. Mevcut kurulumda 011 sonrası 012. | Önceki satış ve alım kimlikleri, barkodlar ve kayıt bağlantıları korunur. Eski alışlar teslim edilmiş tek satırlı belge olarak görünür. | `T12-MIGRATION[empty]`, `T12-MIGRATION[existing]`, `S06-*`, `A07-*`, `G08-*` |

Parça bazında müşteri iadesi ayrı kapsamdır. Döviz, taksit ve karma ödeme 10 kapsamındadır.

## Otomatik doğrulama

Son denemelerde **13 adet 09C PostgreSQL kontrolü**, **86 mevcut PostgreSQL regresyonu** ve **20 tarayıcı kontrolü** geçti. Tarayıcı paketi iki görünümde 09B mağaza gününü, stok, satış, kasa, cari ve altın/takas akışlarını ve ayrı 09C tedarikçi iadesini içerir. Pencereli Chrome 158.0.8127.109, Playwright 1.65.1 ve PostgreSQL 18.6 kullanıldı. Komut, kaynak kimliği, ortam, gerçek çıkış, süre, beklenti ve gözlemler her testin kaydında yer alır. [Tüm koşular ve önceki denemeler](../../artifacts/panel-09c/kosular.md)

| Kimlik | Durum | Beklenen ve gözlenen | Çıkış | Süre (sn) | Kanıt |
| --- | --- | --- | ---: | ---: | --- |
| `T12-MIGRATION[empty]` | Geçti | 012 boş şemaya uygulandı. Belge, satır ve tedarikçi iadesi tabloları RLS etkin olarak açıldı. | 0 | 0.922 | [Koşu](<../../artifacts/panel-09c/delivery-attempt-1/logs/T12-MIGRATION[empty].log>) |
| `T12-MIGRATION[existing]` | Geçti | Eski alım ve satış kimlikleri ile barkodlar korundu. Her iki eski kayıttan da yeni uçlarla iade yapıldı. | 0 | 1.375 | [Koşu](<../../artifacts/panel-09c/delivery-attempt-1/logs/T12-MIGRATION[existing].log>) |
| `T12-PURCHASE[4]` | Geçti | İki eşzamanlı teslim aynı şube kilidinde bekledi. 201/200 yanıtlarıyla tek alış, tek borç ve dört benzersiz barkod kaldı. | 0 | 1.413 | [Koşu](<../../artifacts/panel-09c/delivery-attempt-1/logs/T12-PURCHASE[4].log>) |
| `T12-SALE[race]` | Geçti | Kesişen sepetler 201/409 döndürdü. Tek satış, iki satır ve tek kasa tahsilatı. | 0 | 1.463 | [Koşu](<../../artifacts/panel-09c/delivery-attempt-1/logs/T12-SALE[race].log>) |
| `T12-ROLLBACK[purchase]`, `T12-ROLLBACK[sale]`, `T12-ROLLBACK[refund]` | Geçti | İkinci satırdaki PostgreSQL hatası 503 döndürdü. Kasa, stok, cari ve belge/satış kayıtları geri alındı. Aynı işlem tekrar başarıyla kaydedildi. | 0 | 1.464 / 1.435 / 1.494 | [Alım](<../../artifacts/panel-09c/delivery-attempt-1/logs/T12-ROLLBACK[purchase].log>) · [Satış](<../../artifacts/panel-09c/delivery-attempt-1/logs/T12-ROLLBACK[sale].log>) · [İade](<../../artifacts/panel-09c/delivery-attempt-1/logs/T12-ROLLBACK[refund].log>) |
| `PANEL-09C-DAY[1366x768]`, `PANEL-09C-DAY[1920x1080]` | Geçti | Taslak düzenlendi, satır çıkarıldı, belge yeniden yüklendi. Teslimde stok 4. Tekrar barkodda sepet 2 satır ve 2.500,00 TL. Satışta stok 2, kasa 4.500,00 TL. Tam iadede stok 4, kasa 2.000,00 TL ve borç 3.200,00 TL. | 0 | 4.963 / 4.869 | [1366×768](<../../artifacts/panel-09c/delivery-attempt-1/logs/PANEL-09C-DAY[1366x768].log>) · [1920×1080](<../../artifacts/panel-09c/delivery-attempt-1/logs/PANEL-09C-DAY[1920x1080].log>) |
| `PANEL-09C-PURCHASE[return]` | Geçti | Teslim edilmiş kaynak satırı iade edildi. Stok 3, borç 2.400,00 TL, kasa 2.000,00 TL. | 0 | 4.358 | [Koşu](<../../artifacts/panel-09c/delivery-attempt-1/logs/PANEL-09C-PURCHASE[return].log>) |
| `09C-READY[3000,5080]` | Geçti | Standart portlarda tek yöneticiyle boş özet açıldı. Ticari kayıt oluşturulmadı. | 0 | 1.353 | [Koşu](<../../artifacts/panel-09c/manual-ready-attempt-1/logs/09C-READY[3000,5080].log>) · [Başlatıcı](../../artifacts/panel-09c/manual-standard/launcher.log) |

İlk tarayıcı denemesinde yeni tedarikçi alanının tam metin seçicisi üç senaryoda zaman aşımına uğradı. Mevcut cari testinde iki ayrı 500,00 TL alanı aynı seçiciyle eşleşti. Seçiciler form ve tutar etiketlerine göre güncellendi. Beş senaryo son koşuda geçti. [İlk tarayıcı denemesi](../../artifacts/panel-09c/browser-attempt-1/index.json) · [Teslim koşusu](../../artifacts/panel-09c/delivery-attempt-1/index.json)

## Manuel kabul

### Terminal 1 · Derle

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

### Terminal 2 · Temiz ortamı başlat

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual --store-day
```

Başlatıcı mevcut Bilsoft oturumunun port sahipliğini doğrulayıp 3000 ve 5080 portlarını yeniden kullanır. Ctrl+C sentetik ortamı kapatır.

### Terminal 3 · Chrome

```sh
curl --fail --silent --show-error http://127.0.0.1:5080/health/ready
open -a "Google Chrome" http://127.0.0.1:3000/panel
```

**Giriş yap → İşletme Yöneticisi → demo**. Sentetik hesap parola istemez.

| Kimlik | Adım | Beklenen |
| --- | --- | --- |
| `M09C-01` | **Kasa → Kasayı aç** için `2000,00` girin. **Stok → Ürün kartı aç** ile SKU `DEMO-09C-01`, ad `Sentetik kolye ucu`, kategori `Kolye ucu`, milyem `925`, sabit fiyat `1250,00` girin. **Cari Hesaplar** ekranında `Sentetik Tedarikçi 09C` adlı Tedarikçi kartını oluşturun. | Kasa **2.000,00 TL**, stok **0**. |
| `M09C-02` | **Cari Hesaplar → Alış belgelerini aç → Yeni alış belgesi**. Tedarikçiyi seçin ve nakde `0` girin. **Satır ekle** ile aynı karttan dört satır açın. Fiziksel ve metal alanlarına sırasıyla `2,100`, `2,300`, `2,500`, `2,700` girin. Her satır maliyeti `800,00`. | Dört satır **925 milyem**. Bir satırı düzenleyebilir veya çıkarabilirsiniz. |
| `M09C-03` | **Taslağı kaydet → Belgeyi onayla → Teslim al**. Satırlardaki barkodları açın ve tedarikçi ekstresini kontrol edin. | Belge onaylandıktan sonra teslim alınabilir. Teslimde stok **4**, benzersiz barkod **4**, tedarikçi borcu **3.200,00 TL**, kasa **2.000,00 TL**. |
| `M09C-04` | **Hızlı Satış**’ta iki barkodu sırayla okutun veya yazıp Enter’a basın. İlkini tekrar okutun. **Satışı onayla**. | Uyarı görünür, sepet **2 satır / 2.500,00 TL** kalır. Satış sonrası stok **2**, kasa **4.500,00 TL**. |
| `M09C-05` | **Mağaza Özeti → Satış detayı**. Satırları ve kasa hareketini kontrol edin. Satış detayına dönüp **Tam iadeyi onayla**. | Özette **1 satış**, detayda iki satır ve tek **2.500,00 TL** nakit tahsilatı. İadeden sonra stok **4**, kasa **2.000,00 TL**, tedarikçi borcu **3.200,00 TL**. |
| `M09C-06[tedarikci-iade]` | Ayrı temiz ortam için Terminal 2’yi yeniden başlatıp M09C-01–03’ü tekrarlayın. Teslim belgesinde bir barkodun satırında **Tedarikçiye iade et** seçin. | Kaynak satırda **Tedarikçiye iade edildi**. Stok **3**, borç **2.400,00 TL**, kasa **2.000,00 TL**. |

Kullanıcı kabulü **Çalıştırılmadı**. Komut, çıkış kodu ve süre uygulanamaz.
