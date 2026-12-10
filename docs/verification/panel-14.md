# 14 · Stok sayımı, şube transferi ve açılış aktarımı

[13 manuel kabulü](panel-13.md#manuel-kabul) kullanıcı bildirimiyle **Geçti** olarak kaydedildi. 018 uygulanmadan önce son migration `017_workshop.sql` idi. Oturum ve işlem yetkileri mevcut şube üyeliklerinden okunur.

## İşlevler

| İşlev | Girdi | Çıktı ve hata davranışı | Test |
| --- | --- | --- | --- |
| [Sayım ve barkod](../../src/api/StockOperations/CountStore.cs) · [Panel](../../src/web/app/panel/stok-islemleri/stock-count.tsx) | Seçili şube ve stok giriş izni. Barkod elle yazılır veya klavye tipi okuyucuyla okutulur. | Başlangıçtaki satılabilir parçalar kaydedilir. Beklenen, sayılan, eksik ve fazla ayrı listelenir. Tekrar aynı sayımda adedi değiştirmez. Hatalı biçim, bilinmeyen kod ve aynı işletmenin başka şubesindeki kod ayrı uyarılarla gösterilir. Sayımı bitirmek stok yazmaz. | `T18-COUNT[3,2,1]`, `PANEL-14[1366x768,count]` |
| [Sayım farkının onayı](../../src/api/StockOperations/CountStore.cs) · [Stok raporu](../../src/api/Management/StockAndAccountReports.cs) | Bitmiş sayım, stok giriş ve katalog yazım izni, gerekçe. Çakışan barkod için ekrandaki güncel durum, inceleme kararı ve gerekçe. | Eksik satılabilir parça için çıkış, önceki bir sayımda eksik olarak ayrılmış ve yeniden bulunan parça için giriş. Başlangıçtan sonra hareketi olan veya normal satış akışı dışındaki parçalar inceleme gerektirir. Güncel durum yeniden değişirse eski inceleme 409 alır. Bilinmeyen barkod yeni stok oluşturmaz. Düzeltme hareketi sayım kaydına bağlanır. | `T18-COUNT[sold]`, `T18-COUNT[refund]`, `T18-COUNT[transfer]`, `T18-RACE[sale,apply]`, `T18-ROLLBACK[count]` |
| [Şube transferi](../../src/api/StockOperations/TransferStore.cs) · [Panel](../../src/web/app/panel/stok-islemleri/transfers.tsx) | Aynı işletmede kaynak ve hedef şube, her ikisinde stok giriş ve katalog yazım izni, en fazla 100 farklı barkod. Kaynak gönderir, hedef teslim alır. | Taslak → gönderildi → teslim alındı. Yolda iki şubenin satılabilir stokundan ayrı görünür. Teslimde hedefte aynı barkod açılır. Fiziksel kimlik ve önceki şube hareketleri kalıcıdır. Hedefte aynı SKU ve milyem varsa yerel ürün kartı kullanılır. Kart yoksa kaynak kart bilgileriyle açılır. Farklı milyem veya hedef barkod çakışması 409 ve düzeltme gerektirir. Tekrar aynı gönderimi veya teslimi çoğaltmaz. | `T18-TRANSFER[1,3]`, `T18-AUTH[1,2,3]`, `T18-ROLLBACK[send]`, `T18-ROLLBACK[receive]`, `PANEL-14[1366x768,transfer]` |
| [CSV biçimi ve önizleme](../../src/api/StockOperations/OpeningCsv.cs) · [Panel](../../src/web/app/panel/stok-islemleri/opening.tsx) | Hedef şube ve en az bir CSV. UTF-8, başlık satırı, noktalı virgül ayırıcı, virgüllü ondalık, binlik ayıracı kullanılmadan. Sütunlar şablondaki adları taşır ve sırası değişebilir. Bir pakette en fazla 200 satır ve panel yüklemesinde 128.000 bayt. | Şube, sütun konumları, yeni/eşleşen/mükerrer/hatalı satırlar, parça ve gram toplamları, kasa ile müşteri/tedarikçi TL ve has gram ayrı görünür. Önizleme iş kaydı oluşturmaz. Mevcut ürün SKU ile, cari kart tür ve ad ile, parça önceki aktarımın kaynak kodu ile eşleşir. Hatalı veya çakışan paket 400. | `T18-IMPORT[invalid,duplicate]`, `T18-IMPORT[stale,1.250000g,-2.125000g]`, `PANEL-14[1366x768,import]` |
| [Açılış paketi onayı](../../src/api/StockOperations/OpeningStore.cs) · [018 migration](../../db/migrations/018_stock_operations.sql) | Katalog, stok girişi, kasa açılışı, cari yönetimi yetkileri; CSV ve güncel önizleme anahtarı. | Paket ve kaynak satırları oluşan kayıtlara bağlanır. Kayıt tek transaction’da yapılır. Aynı paket tekrar yüklenirse kayıtlı sonuç döner. Aynı tutardaki açılış eşleşir, farklı açılış engellenir. Veriler değiştiyse 409 ve güncel önizleme. Ara yazım hatası 503 verir ve tüm değişiklikler geri alınır. | `T18-IMPORT[2,2000TRY,500TRY,800TRY]`, `T18-ROLLBACK[import]`, `T18-MIGRATION[empty]`, `T18-MIGRATION[existing,017]` |

## Otomatik doğrulama

- **14 API ve migration** · 16/16 geçti. Boş ve 017 veritabanı, satış/sayım yarışı, hareket sonrası yeniden inceleme, çift gönderim/teslim, yanlış şube, eşzamanlı paket onayı ve dört kontrollü geri alma doğrulandı. [Koşu](../../artifacts/panel-14/14-attempt-3/index.json)
- **14 Chrome** · Sayım, transfer ve açılış aktarımı tek İşletme Yöneticisiyle 3/3 geçti. [Koşu](../../artifacts/panel-14/14-attempt-3/index.json)
- **Stok regresyonu** · 14/14 geçti. [Koşu](../../artifacts/panel-14/stock-attempt-2/index.json)
- **Satış regresyonu** · 14/14 geçti. [Koşu](../../artifacts/panel-14/sales-attempt-2/index.json)
- **Kasa regresyonu** · 22/22 geçti. [Koşu](../../artifacts/panel-14/cash-attempt-1/index.json)
- **Cari regresyonu** · 20/20 geçti. [Koşu](../../artifacts/panel-14/accounts-attempt-2/index.json)
- **12 rapor regresyonu** · 13/13 geçti. [Koşu](../../artifacts/panel-14/12-attempt-2/index.json)
- **13 atölye regresyonu** · 15/15 geçti. [Koşu](../../artifacts/panel-14/13-attempt-1/index.json)
- **Standart portlar** · Stok İşlemleri sayfası ve beş CSV 3000’de, API 5080’de HTTP 200. Girişte tek İşletme Yöneticisi ve altı boş veri sayacı. [Koşu](../../artifacts/panel-14/standard-ports-attempt-1/index.json)

İlk turda ürün kartı yazımındaki parametre eksikliği ve giriş sonrası dönüş adresi düzeltildi. İkinci turda PostgreSQL’in ayrı komut beklentisine göre sayım ve transfer yazımları aynı transaction içinde ayrı sorgulara bölündü. Önceki denemeler, tam komutlar, ortam, kaynak kümesi, süreler ve gözlemler ayrı kanıt yollarında tutulur. [Koşu dizini](../../artifacts/panel-14/kosular.md)

## Manuel kabul

Normal Google Chrome’da **Giriş yap → İşletme Yöneticisi** ile giriş yapın. Başlangıç şubesi **demo**. Senaryolar arasında mevcut başlatıcıyı yeniden çalıştırarak temiz sentetik veritabanı açın.

### Terminal 1 · Derleme gerektiğinde

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

### Terminal 2 · Mevcut başlatıcı

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual --store-day
```

### Terminal 3 · API ve Chrome

```sh
curl --fail --silent --show-error http://127.0.0.1:5080/health/ready
open -a "Google Chrome" http://127.0.0.1:3000/panel/stok-islemleri
```

[Stok işlemleri](http://127.0.0.1:3000/panel/stok-islemleri) · [Stok](http://127.0.0.1:3000/panel/stok) · [Satış](http://127.0.0.1:3000/panel/satis) · [Kasa](http://127.0.0.1:3000/panel/kasa) · [Cari](http://127.0.0.1:3000/panel/cari) · [Raporlar](http://127.0.0.1:3000/panel/raporlar)

### M14-01 · Barkodlu sayım

1. **Stok → Ürün kartı aç** ile SKU `DEMO-14-SAYIM`, ad **Sentetik kolye**, kategori **Kolye**, milyem **925**, satış fiyatı **1.250,00 TL** girin. Aynı kartla üç kez **Stok girişi** yapın. Her parça için fiziksel ve metal **2,500 g**. Temiz ortamda barkodlar `BK-D000001`, `BK-D000002`, `BK-D000003`. Stok **3**.
2. **Stok İşlemleri → Stok sayımı → Sayımı başlat**. `BK-D000001` barkodunu iki kez, `BK-D000002` barkodunu bir kez okutun. Tekrar uyarısı görünür. **Sayımı bitir**. Beklenen **3**, sayılan **2**, eksik **1**, fazla **0**, satılabilir stok **3**.
3. Fark gerekçesi **Sentetik raf sayımı** ile **Farkı stoka uygula**. Stok **2**. **Raporlar → Stok ve Hareket** bir **Sayım farkı çıkışı** ve sayım kaydı bağlantısı gösterir. Altın kasası ve TL kasa hareketi **0**.

**M14-01B · Sayım sırasında satış.** Ayrı temiz ortamda aynı üç parçayı ekleyin ve kasayı **2.000,00 TL** ile açın. Sayımı başlatıp ilk iki barkodu okutun. Üçüncü barkodu **Hızlı Satış** ekranında **1.250,00 TL** nakit satın. Sayımı bitirin. Üçüncü barkod **Satıldı** ve inceleme bekliyor görünür. **Güncel stok durumunu koru**, gerekçe **Asıl satış doğrulandı** ile incelemeyi kaydedin. Farkı onaylayın. Stok **2**, kasa **3.250,00 TL**, bir satış çıkışı ve sıfır ek sayım çıkışı. Altın kasası **0**.

### M14-02 · Şubeler arası transfer

1. Temiz ortamda **demo** şubesinde `DEMO-14-TRANSFER` SKU, **Sentetik kolye ucu**, **Kolye ucu**, **925 milyem**, **1.250,00 TL** ürün kartı ve fiziksel/metal **2,500 g** tek parça oluşturun. Barkodu kopyalayın. Kaynak stok **1**, hedef **0**.
2. **Stok İşlemleri → Şube transferi**. Hedef **demo-a-ek**. Barkodu ekleyip **Taslağı kaydet** seçin. Taslakta stok **1/0**. **Transferi gönder** seçildiğinde belge **Gönderildi · Yolda**, stok **0/0**.
3. Üst menüden **demo-a-ek** seçin ve **Şube transferi** bölümünü açın. Aynı belgeyi **Transferi teslim al** ile tamamlayın. Stok **0/1**. Hedef stokta barkod ilk etiketle aynıdır. Teslim eylemi kapanır. İki hedef sekmesi açık tutulup aynı teslim tekrar gönderilirse satılabilir adet **1** kalır.
4. Stok raporunda kaynakta bir **Transfer çıkışı**, hedefte bir **Transfer girişi** aynı belgeyi açar. Altın ve TL kasa hareketi **0**.

### M14-03 · Açılış aktarımı

Temiz ortamda kasa açmadan ve kart eklemeden **Stok İşlemleri → Açılış aktarımı** bölümünü açın. Dört örneği kendi alanlarına yükleyin.

| Dosya | Örnek veri |
| --- | --- |
| [Ürün kartları](../../src/web/public/ornekler/acilis/urunler.csv) | `DEMO-14-KOLYE`, Sentetik kolye, Kolye, 925 milyem, 1.250,00 TL |
| [Tekil stok](../../src/web/public/ornekler/acilis/parcalar.csv) | `ACILIS-14-01` 2,500 / 2,400 g ve `ACILIS-14-02` 3,000 / 2,800 g |
| [Kasa açılışı](../../src/web/public/ornekler/acilis/kasa.csv) | 2.000,00 TL |
| [Cari açılışlar](../../src/web/public/ornekler/acilis/cariler.csv) | Sentetik Müşteri 14 borcu 500,00 TL ve Sentetik Tedarikçi 14 borcu 800,00 TL |
| [Hatalı stok örneği](../../src/web/public/ornekler/acilis/parcalar-hatali.csv) | İkinci parçada 3,000 g fiziksel ve 3,100 g metal |

1. **Aktarımı önizle**. Hedef **demo**, altı yeni satır, bir kart, iki parça, **5,500 g** fiziksel, **5,200 g** metal, **4,810000 has g** satılabilir stok. Kasa açılışı **2.000,00 TL**, müşteri **500,00 TL**, tedarikçi **800,00 TL**, has gram carileri **0**. Önizleme sırasında gerçek stok **0**, kasa ve cari açılışlar yok.
2. **Açılışı onayla ve kaydet**. Paket referansı görünür. **Stok/Kasa/Cari** ekranlarında önizlemeyle aynı sonuçları karşılaştırın. Stok gramı **4,810000 has g**, altın kasası **0,000000 has g** ve kasa hareketi **0**.
3. Aynı dosyaları tekrar önizleyin. Uygulama kayıtlı paket referansını gösterir. Stok **2**, kasa **2.000,00 TL**, müşteri **500,00 TL**, tedarikçi **800,00 TL**.
4. Ayrı temiz ortamda **Hatalı stok örneği** ile üç diğer dosyayı yükleyin. **Tekil stok, satır 3** hatalı görünür ve onay kapanır. Stok **0**, kasa günü ve cari açılış **0**.

| Kimlik | Durum | Beklenen | Gözlenen | Koşu |
| --- | --- | --- | --- | --- |
| `M14-01[3,2,1]` | Çalıştırılmadı | Tekrar barkod adedi değiştirmez. Onaydan önce 3, sonra 2 stok. | Kullanıcının manuel kabulü bekleniyor. | Komut, çıkış ve süre uygulanamaz. |
| `M14-01B[satış,1250TRY]` | Çalıştırılmadı | Satış ikinci bir stok çıkışına dönüşmez. | Kullanıcının manuel kabulü bekleniyor. | Komut, çıkış ve süre uygulanamaz. |
| `M14-02[demo,demo-a-ek]` | Çalıştırılmadı | Yolda 0/0, teslimde 0/1 ve aynı barkod. | Kullanıcının manuel kabulü bekleniyor. | Komut, çıkış ve süre uygulanamaz. |
| `M14-03[2,2000TRY,500TRY,800TRY]` | Çalıştırılmadı | Kayıt ve tekrar aynı toplamları gösterir. Hatalı paket sıfır yazım. | Kullanıcının manuel kabulü bekleniyor. | Komut, çıkış ve süre uygulanamaz. |
