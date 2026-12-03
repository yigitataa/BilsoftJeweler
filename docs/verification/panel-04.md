# 04 · Ürün kartı, tekil stok ve barkod etiketi

## İşlev sözleşmeleri

| İşlev | Girdi | Çıktı ve hata davranışı | Doğrulama |
| --- | --- | --- | --- |
| [Ürün kartı açma](../../src/api/Inventory/InventoryEndpoints.cs) · [Kalıcı depo](../../src/api/Inventory/InventoryStore.cs) | Seçili şube, SKU, ad, kategori, 1–1000 arası milyem ve pozitif sabit TL fiyatı. Fiyat en çok iki ondalık basamak. | HTTP 201 ve ürün kartı. Stok 0 kalır. SKU büyük harfe çevrilir ve şube içinde tektir. Yinelenen SKU 409, geçersiz alan 400, yazma yetkisi eksikliği 403. | `I04-RECEIPT`, `I04-DUPLICATE`, `I04-AUTH` |
| [Tekil stok girişi](../../src/api/Inventory/InventoryStore.cs) · [Veritabanı migration’ı](../../db/migrations/003_inventory.sql) | Ürün kimliği, istek kimliği, pozitif fiziksel ve metal gram. En çok üç ondalık basamak. Metal gram fiziksel gramı aşamaz. | HTTP 201, benzersiz barkodlu parça ve bir giriş hareketi. Hareket hatasında işlem bütünüyle geri alınır ve HTTP 503 döner. Aynı istek kimliğiyle aynı girdi 200 ve aynı parçayı, farklı girdi 409 döndürür. Başka şubenin ürünü 404. | `I04-RECEIPT`, `I04-WEIGHT[*]`, `I04-ROLLBACK`, `I04-RETRY[parallel]` |
| [Has gram hesabı](../../db/migrations/003_inventory.sql) | Metal gram `numeric(12,3)` ve karttan parçaya aktarılan milyem. | `metal_grams × fineness ÷ 1000` hesabı PostgreSQL'de yapılır ve `numeric(15,6)` olarak tutulur. API, en az dört ve en fazla altı ondalık basamakla metin döndürür. 2,500 g × 925 / 1000 → 2,312500 g, ekranda 2,3125 g. 2,500 g fiziksel ve 1,001 g metal ağırlığı için 0,925925 g. | `I04-RECEIPT` |
| [Şube envanteri ve barkod arama](../../src/api/Inventory/InventoryEndpoints.cs) · [Panel](../../src/web/app/panel/stok/inventory.tsx) | Doğrulanmış JWT, seçili şube, aramada parça barkodu. | Üye için kartlar, parçalar ve iki işlem izni. Kodla arama yalnız seçili şubeye bakar. Elle giriş ve klavye tipi okuyucunun Enter tuşu aynı arama formunu gönderir. Oturumsuz erişim 401, şube dışı erişim ve eşleşmeyen kod 404, bağlantı hatası 503. | `I04-AUTH`, `I04-UI[states]`, `PANEL-STOCK[1366x768]`, `PANEL-STOCK[1920x1080]` |
| [Etiket](../../src/web/app/panel/stok/stock-label.tsx) · [Code 128](../../src/web/app/panel/stok/code128.ts) | Parçanın kalıcı barkodu, `catalog.write` ve doğrulanmış şube üyeliği. | Okunabilir kod metni ve 50 × 25 mm tek sayfa baskı. Yeniden baskı aynı kodu kullanır. Etiket adresi şube dışında 404, üye salt okumadaysa 403. Code 128 mod-103 kontrolü ve iki uçta 10 modül boşluk kullanılır. [Code 128 referansı](https://www.iso.org/standard/87124.html) | `I04-AUTH`, `I04-LABEL[decode]`, `PANEL-STOCK[1366x768]`, `PANEL-STOCK[1920x1080]` |
| [Yerel port başlatıcısı](../../scripts/local_ports.py) · [Panel test başlatıcısı](../../tests/e2e/panel_fixture.py) | Yerel web 3000 ve API 5080. | Proje sahibi doğrulanan önceki hizmet sinyalle kapanır. Portlar boşaldıktan sonra yeniden kullanılır. Bilsoft olarak doğrulanamayan dinleyici kalır ve komut çakışma bildirir. Otomatik koşucular geçici portlarla çalışır. | `I04-PORT[foreign]`, `I04-PORT[restart]` |

03’te kayıtlı [01 ticari yetki matrisi](panel-03.md#01-ticari-rol-matrisi) uyarınca ürün kartı ve etiket için `catalog.write`, fiziksel giriş için `stock.receive` kullanılır. Mevcut üyeliklerin ikisi de varsayılan olarak kapalıdır. Şube yöneticisi ve stok görevlisine sentetik kabul ortamında iki izin verilir. Satış ve kasa önizlemeleri 04 kapsamının dışındadır.

## Otomatik doğrulama

macOS 15.8.3 arm64, .NET 10.0.404, Node.js 22.23.2, npm 10.9.8 ve PostgreSQL 18.6. Tarayıcı koşularında `PLAYWRIGHT_CHANNEL=chrome`, Playwright 1.65.1 ve Chrome 158.0.8127.91 kullanıldı. Tam komut, ortam, commit, değişiklik kümesi, gerçek çıkış ve süre her bağlantıdaki koşu kaydında bulunur.

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre (sn) | Kanıt |
| --- | --- | --- | --- | ---: | ---: | --- |
| `I04-MIGRATION[empty]` | Geçti | 001–003 boş DB’ye uygulanır. | Üç RLS etkin envanter tablosu ve sıfır satır. | 0 | 0.821 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-MIGRATION[empty].log>) |
| `I04-MIGRATION[existing]` | Geçti | 001–002 ve sentetik fiyat korunur. | Fiyat ve makas yetkisi aynı. Yeni stok yazım izinleri kapalı. | 0 | 1.445 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-MIGRATION[existing].log>) |
| `I04-RECEIPT` | Geçti | Kart 0, giriş 1, has gram ve etiket kalıcı. | 1 kart/1 parça/1 hareket, 2.312500 PostgreSQL has gram, iki etikette aynı kod. Ayrı metal ağırlığında 0.925925. | 0 | 1.110 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-RECEIPT.log>) |
| `I04-DUPLICATE` | Geçti | Aynı şubede yinelenen SKU 409. | A'da 409, B'de aynı SKU ile 201. | 0 | 1.079 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-DUPLICATE.log>) |
| `I04-AUTH` | Geçti | 401/403/404, işlem izinleri ve RLS. | Oturumsuz 401, salt okuma 403, yabancı şube 404. Bağlamsız 0 satır, doğrudan yazım 42501. | 0 | 1.132 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-AUTH.log>) |
| `I04-ROLLBACK` | Geçti | Hareket hatasında parça geri alınır. | HTTP 503 ve 0 parça/0 hareket. Tetikleyici kaldırılınca 1 parça/1 hareket. | 0 | 1.151 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-ROLLBACK.log>) |
| `I04-RETRY[parallel]` | Geçti | Tekrarlı giriş aynı parçayı döndürür. | 201/200, aynı barkod ve 1 hareket. Aynı istek kimliğiyle farklı ağırlık 409. | 0 | 1.107 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-RETRY[parallel].log>) |
| `I04-WEIGHT[0]` | Geçti | Fiziksel/metal 0/0 reddedilir. | HTTP 400, 0 parça/0 hareket. | 0 | 1.091 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-WEIGHT[0].log>) |
| `I04-WEIGHT[-1]` | Geçti | Fiziksel/metal -1/1 reddedilir. | HTTP 400, 0 parça/0 hareket. | 0 | 1.081 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-WEIGHT[-1].log>) |
| `I04-WEIGHT[2.5001]` | Geçti | Fiziksel/metal 2.5001/2.500 reddedilir. | HTTP 400, 0 parça/0 hareket. | 0 | 1.100 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-WEIGHT[2.5001].log>) |
| `I04-WEIGHT[metal-over]` | Geçti | Fiziksel/metal 2.500/2.501 reddedilir. | HTTP 400, 0 parça/0 hareket. | 0 | 1.130 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-WEIGHT[metal-over].log>) |
| `PANEL-STOCK[1366x768]` | Geçti | Kart, stok, barkod ve etiket çalışır. | 0 → 1 stok. 2,500 / 2,500 / 2,3125 g. Elle ve Enter ile eşleşti. Yeniden baskı aynı kod. Ek şubede 404. | 0 | 4.487 | [Koşu](<../../artifacts/panel-04/reprint-attempt-2/logs/PANEL-STOCK[1366x768].log>) |
| `PANEL-STOCK[1920x1080]` | Geçti | Aynı akış büyük ekranda çalışır. | Kart, parça, tek sayfa etiket ve seçili şube araması doğrulandı. | 0 | 3.883 | [Koşu](<../../artifacts/panel-04/reprint-attempt-2/logs/PANEL-STOCK[1920x1080].log>) |
| `I04-UI[states]` | Geçti | Yükleniyor, boş, 503 ve 403 ayrılır. | Dört durum görüldü. 503 sonrasında yeniden yükleme çalıştı. | 0 | 3.095 | [Koşu](<../../artifacts/panel-04/final-attempt-1/logs/I04-UI[states].log>) |
| `I04-PORT[foreign]` | Geçti | Yabancı süreç kalır ve çakışma bildirilir. | Yabancı dinleyici açık kaldı, PID bildirildi. | 0 | 0.107 | [Koşu](<../../artifacts/panel-04/ports-attempt-1/logs/I04-PORT[foreign].log>) |
| `I04-PORT[restart]` | Geçti | Bilsoft oturumu aynı portlarda yeniden başlar. | Sahiplik doğrulandı, eski başlatıcı çıkış 0 ile kapandı. 3000/5080 üzerinde stok tarayıcı akışı geçti, çıkışta iki port boş. | 0 | 6.575 | [Koşu](<../../artifacts/panel-04/ports-attempt-1/logs/I04-PORT[restart].log>) |
| `I04-LABEL[page]` | Geçti | Bir sayfa, yaklaşık 50 × 25 mm. | Tek sayfa, 142.08 × 71.04 pt. Tarayıcı baskı CSS’i 50 × 25 mm. | 0 | 0.047 | [Koşu](<../../artifacts/panel-04/reprint-attempt-2/logs/I04-LABEL[page].log>) |
| `I04-LABEL[raster]` | Geçti | Baskı sayfası 300 DPI’da okunabilir. | Ürün adı, barkod çizgileri ve BK-D000001 kodu sayfa içinde. | 0 | 0.040 | [Koşu](<../../artifacts/panel-04/reprint-attempt-2/logs/I04-LABEL[raster].log>) |
| `I04-LABEL[decode]` | Geçti | Basılabilir çıktı Code 128 olarak çözülür. | Apple Vision, PDF rasterından BK-D000001 okudu. | 0 | 3.759 | [Koşu](<../../artifacts/panel-04/reprint-attempt-2/logs/I04-LABEL[decode].log>) |
| `I04-LABEL[reprint-page]` | Geçti | Yeniden baskı da tek etiket sayfasıdır. | İkinci PDF de tek sayfa ve 142.08 × 71.04 pt. | 0 | 0.019 | [Koşu](<../../artifacts/panel-04/reprint-attempt-2/logs/I04-LABEL[reprint-page].log>) |
| `I04-LABEL[reprint-raster]` | Geçti | İkinci PDF 300 DPI’da okunabilir. | Aynı ürün adı, barkod çizgileri ve kod sayfa içinde. | 0 | 0.031 | [Koşu](<../../artifacts/panel-04/reprint-attempt-2/logs/I04-LABEL[reprint-raster].log>) |
| `I04-LABEL[reprint-decode]` | Geçti | İkinci çıktı ilk çıktıyla aynı barkodu içerir. | Apple Vision yeniden baskı PDF’sinden BK-D000001 okudu. | 0 | 0.310 | [Koşu](<../../artifacts/panel-04/reprint-attempt-2/logs/I04-LABEL[reprint-decode].log>) |
| `I04-LABEL[identical-raster]` | Geçti | İlk ve ikinci baskı görselleri eşit. | 300 DPI PNG dosyaları bayt düzeyinde aynı. | 0 | 0.004 | [Koşu](<../../artifacts/panel-04/reprint-attempt-2/logs/I04-LABEL[identical-raster].log>) |

**Regresyonlar.** 03 JWT oturumu, şube izolasyonu ve makas senaryoları ile kamu API/TV/vitrin, kontrollü GoldAPI, fiyat .NET ve PostgreSQL testleri geçti. Satış önizlemesinden Stok ekranına gidildiğinde başlayan envanter okuması ilk iki Satış regresyonunda eski izin listesine takıldı. İzin listesi yalnız Stok ziyareti sırasında bu okumaya izin verecek şekilde düzeltildi, iki ekran boyutu yeniden geçti. [İlk regresyon koşuları](../../artifacts/panel-04/regression-attempt-1/index.json) · [Son koşular](../../artifacts/panel-04/final-attempt-1/index.json).

İlk etiket çözümü denemesinde macOS Vision, korumalı ortamda çıkarım bağlamı açamadı. Gerçek çıkış -5, süre 5.429 sn. Yerel tekrar aynı raster etiketten kodu okudu. [İlk etiket koşusu](../../artifacts/panel-04/label-attempt-1/index.json) · [Vision tekrarı](../../artifacts/panel-04/label-attempt-2/index.json).

[İlk stok koşuları](../../artifacts/panel-04/functional-attempt-1/index.json) · [Port ve standart başlatma koşuları](../../artifacts/panel-04/ports-attempt-1/index.json) · [Baskı ve yeniden baskı koşuları](../../artifacts/panel-04/reprint-attempt-2/index.json).

Yeniden baskının ilk kanıt koşusunda ikinci PDF ekran medyasıyla üretildi ve Letter boyutunda gözlendi. İki belgenin de baskı medyası ve sayfa boyutu doğrulanınca aynı çıktılar alındı. [İlk yeniden baskı ölçümü](<../../artifacts/panel-04/reprint-attempt-1/logs/I04-LABEL[reprint-page].log>) · [Son örnek etiket PDF’si](<../../artifacts/panel-04/reprint-attempt-2/browser/PANEL-STOCK[1366x768]/label.pdf>).

## Kabul durumu

| Kimlik | Durum | Beklenen ve gözlenen | Koşu |
| --- | --- | --- | --- |
| `I04-DEVICE[printer]` | Bloke | 50 × 25 mm fiziksel etiket %100 ölçekle basılmalı. Fiziksel yazıcıya erişim yok. Tarayıcı PDF’si ayrı koşuda doğrulandı. | Komut, çıkış ve süre uygulanamaz. |
| `I04-DEVICE[scanner]` | Bloke | Basılı etiket klavye tipi okuyucuyla okutulmalı. Fiziksel okuyucuya erişim yok. Chrome klavye girdisi ve raster barkod çözümü ayrı koşularda doğrulandı. | Komut, çıkış ve süre uygulanamaz. |
| `M04-01`–`M04-07` | Geçti | Kullanıcı 3 Aralık 2026’da 04 manuel kabulünün geçtiğini bildirdi. | Kullanıcı bildirimi için komut, çıkış kodu ve süre uygulanamaz. Önceki Chrome koşusu 0 / 7.085 sn. [Adım sonuçları ve kanıtlar](../../artifacts/panel-04/manual-browser-results.md) |

## Manuel kabul

Geçici PostgreSQL kümesi, sentetik kimlik sağlayıcısı, web ve API tek başlatıcıyla açılır. Başlatıcı önce 3000 ve 5080 portlarını denetler. Projeye ait önceki süreç varsa düzgünce kapatır. Çakışan farklı uygulama varsa PID’yi bildirir ve durur. Terminal 2’de Ctrl+C, bu geçici oturumu ve verisini kapatır.

**Terminal 1 · Derle**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web run build
```

**Terminal 2 · Standart portlarda başlat**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual
```

**Terminal 3 · Chrome aç**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
node src/web/node_modules/playwright/cli.js open --channel chrome --ignore-https-errors http://127.0.0.1:3000/panel/stok
```

Bu Chrome oturumu geçici sağlayıcının kendinden imzalı HTTPS sertifikasını kabul eder.

| Kimlik | İşlem | Beklenen sonuç |
| --- | --- | --- |
| `M04-01` | [Stok panelini](http://127.0.0.1:3000/panel/stok) aç ve **A · Stok görevlisi** ile giriş yap. [API hazırlık](http://127.0.0.1:5080/health/ready) adresi de açılabilir. | Şube `demo`. Ürün kartı ve fiziksel parça listeleri boş. API hazırlık HTTP 200. |
| `M04-02` | **Ürün kartı aç** formuna SKU `DEMO-GMS-01`, ürün adı `Gümüş kolye ucu`, kategori `Kolye ucu`, milyem `925`, sabit fiyat `1250,00` gir. **Kartı kaydet**. | Bir ürün kartı, sabit fiyat **1.250,00 TL**, stok **0**. |
| `M04-03` | **Stok girişi** formunda bu kartı seç. Fiziksel ve metal ağırlığının her birine `2,500` yaz. **Parçayı stoka al**. | Stok **1**, fiziksel ağırlık **2,500 g**, metal ağırlık **2,500 g**, has gram **2,3125 g**. Yeni ortamda ilk geçerli giriş `BK-D000001`. |
| `M04-04` | Parça satırında **Etiket** ve **Yazdır** seç. Yazdırma penceresinde 50 × 25 mm, %100 ölçek, başlık ve altbilgi kapalı ayarlarıyla yazdır veya PDF’ye kaydet. Kapatıp etiketi tekrar aç. | Bir etiket, Code 128 çizgileri ve okunabilir aynı barkod metni. Yeniden açılış ve baskı stok adedini artırmaz. |
| `M04-05` | Barkod kutusuna etiketteki kodu gir. Önce **Ara**, sonra kutuya yeniden yazıp **Enter** kullan. Okuyucu varsa kutuya odaklanıp etiketi okut. | Her iki giriş de aynı tekil parçayı ve üç ağırlığı gösterir. |
| `M04-06` | Çıkış yap ve **A · Salt okuma** ile giriş yap. Ardından **B · Makas yöneticisi** ile `demo-b` şubesinde aynı kodu ara. | A kartı, ağırlıkları ve barkodu okur. Yazma ve etiket kontrolleri gizlenir. B aynı kodla eşleşme bulamaz. |
| `M04-07` | A · Stok görevlisi olarak tekrar giriş yap. Aynı SKU ile kart açmayı dene. Stok girişinde fiziksel `2,500`, metal `2,501` gir. | SKU yinelenmesi ve gramaj için ayrı uyarılar görünür. Stok **1** kalır. |
