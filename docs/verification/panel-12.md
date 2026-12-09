# 12 · Yönetici özeti ve işlem raporları

## İşlevler

| İşlev | Girdi | Çıktı ve hata davranışı | İlgili test |
| --- | --- | --- | --- |
| [Mağaza Özeti](../../src/web/app/panel/store-day.tsx) · [API ve okuma](../../src/api/Management/StoreDayStore.cs) | Doğrulanmış oturum ve seçili şube. İş günü sunucunun İstanbul saatinden gelir. | Bugünkü brüt satış, tam iade, net satış, tedarikçi alımı, satılabilir parça, kasa ve son işlemler. Ödenmemiş müşteri ve tedarikçi bakiyeleri TL ve has gram olarak ayrı. Bekleyen, belirsiz veya hata almış e-belge ilgili satışa açılır. Yükleme, hata ve doğrulanmış boş durumlar ayrı gösterilir. | `T16-RECONCILE[*]`, `T16-ACCOUNTS[*]`, `T16-DOCS[*]`, `PANEL-09B-SUMMARY[states]`, `PANEL-11[1366x768]` |
| [Rapor API](../../src/api/Management/StoreDayEndpoints.cs) · [Dönem](../../src/api/Management/ReportRequest.cs) · [Filtre ekranı](../../src/web/app/panel/raporlar/reports.tsx) | Şube ve rapor türü. Günlük, aylık veya yıllık filtrede referans tarihi, özel dönemde iki tarih. Cari raporda müşteri veya tedarikçi seçilebilir. | Tarih aralığının iki günü de dahildir. Her sınır İstanbul gece yarısından UTC’ye çevrilir. Varsayılan tarih İstanbul’da bugündür. Geçersiz filtre 400, oturumsuz istek 401, şube dışı istek 404, PostgreSQL hatası 503. Filtreler URL’de saklanır. | `T16-PERIOD[*]`, `T16-EMPTY[*]`, `T16-AUTH[*]`, `PANEL-12[states,branch-2]` |
| [Satış, iade ve alım kaynağı](../../src/api/Management/StoreDayStore.cs) · [Satır bağlantıları](../../src/web/app/panel/raporlar/report-content.tsx) | Dönemde kaydedilmiş satış, iade, teslim alınmış tedarikçi alımı veya tedarikçiye parça iadesi. | Bir satış başlığı bir işlem, ürün kalemleri satış satırı olarak sayılır. Satış, takas ve iade kendi gerçekleşme dönemlerinde görünür. İade satırı asıl satışa ya da takasa açılır. Bekleyen alış taslakları toplamı etkilemez. Alım ve tedarikçi iadesi kaynak belgeyi açar. Boş dönem sıfır toplam döndürür. | `T16-REFUND[next-day]`, `T16-SALE[*]`, `T16-RECONCILE[*]`, `PANEL-12-RECONCILE[1366x768]` |
| [Stok ve hareket](../../src/api/Management/StockAndAccountReports.cs) · [016 şube politikası](../../db/migrations/016_stock_movement_reporting.sql) · [Stok kayıt saati](../../src/api/Inventory/InventoryStore.cs) | Şube, seçilen dönem ve gerçek stok hareketleri. Yeni alımlarda belge ve stok girişleri aynı işlem zamanını kullanır. | Bugünkü satılabilir stok adet, fiziksel gram ve has gram olarak görünür. Dönem hareketleri stok giriş ve çıkış yönüyle ayrı tablodadır. Barkod, alış ve satış bağlantıları kaynağa açılır. Stok hareketi SELECT izni şube üyeliğiyle sınırlıdır. Kârlılık ve TL stok değerlemesi için doğrulanmış yöntem bulunmadığından rapor adet, gram ve kaydedilmiş işlem tutarlarını kullanır. | `T16-PERIOD[*]`, `T16-AUTH[*]`, `T16-RECONCILE[*]`, `PANEL-12-RECONCILE[1366x768]` |
| [Kasa ve ödeme](../../src/api/Management/CashReport.cs) · [Kasa mutabakatı](../../src/api/Cash/CashStore.cs) | Kasa günleri, TL ve POS hareketleri, döviz, altın ve kaydedilmiş ödeme bileşenleri. | TL fiziksel nakit ve POS gün bazında ve dönem hareketi olarak ayrı gösterilir. USD, EUR ve has gram için devir, hareket farkı ve dönem sonu görünür. Döviz ve has gram TL ödemesinde kaydedilmiş kur ve tutar kullanılır. POS komisyonu ayrı gösterilir. 015 sayımı ile beklenen tutar ayrı kalır ve fark önceki kapanışlarla birlikte açılır. | `T16-CASH[*]`, `T16-SALE[*]`, `C11-REOPEN[*]`, `C15-CONFIRM[*]`, `PANEL-09B-CASH[reopen]` |
| [Cari Ekstre](../../src/api/Management/StockAndAccountReports.cs) · [Ekstre kaydı](../../src/web/app/panel/cari/accounts.tsx) | Şube, dönem ve isteğe bağlı cari türü. Kaynak ekranında cari kart ve hareket kimliği. | Kart ve birim bazında devir, borç, alacak ve dönem sonu ayrı gösterilir. Pozitif müşteri bakiyesi müşteriden alacağı, pozitif tedarikçi bakiyesi tedarikçiye borcu gösterir. Özet her kartın pozitif bakiyesini birim bazında toplar. Satırdan cari kayda, ilgili alışa, satışa, kasa ya da altın hareketine gidilebilir. Bulunamayan hareket uyarı gösterir. | `T16-ACCOUNTS[*]`, `T16-RECONCILE[*]`, `PANEL-12-RECONCILE[1366x768]` |

## Otomatik doğrulama

Son denemelerde **11 rapor PostgreSQL kontrolü**, **2 rapor Chrome kontrolü**, **55 regresyon** ve **4 derleme, hazırlık ve kaynak farkı kontrolü** geçti. İlk denemelerde yerel çalışma ortamı PostgreSQL paylaşımlı belleğini ve tarayıcı başlatmayı engelledi. Sonraki denemelerde geçici veritabanı ve Chrome açıldı. Tarih alanının etiketi, 09B kapanış seçicileri ve çok bileşenli POS koşusunun yönetici fixture’ı düzeltildikten sonra ilgili tekrarlar geçti.

| Kontrol | Durum | Gözlenen |
| --- | --- | --- |
| İstanbul gece yarısı, ay ve sonraki gün iadesi | Geçti | 20:59:59 UTC eski güne, 21:00:00 UTC yeni güne düştü. Kasım satışına ait iade Aralık döneminde, asıl satış kimliğiyle göründü. Yıllık ve özel aralıkta ikisi birlikte net 0,00 TL verdi. |
| Çok satırlı ve karma ödeme | Geçti | 25 USD × 34,00 TL ve 1.650,00 TL nakit aynı 2.500,00 TL satışı bir kez saydı. Kur değişince iade özgün 850,00 TL karşılığı korudu. İki nakit ve iki kart bileşeni bir nakit ve bir POS hareketine bağlandı. |
| Boş dönem, 503 ve şube dışı erişim | Geçti | Boş raporlar ve gerçek depo hatası ayrı sonuç verdi. Yabancı şube beş raporda 404, oturumsuz istekler 401 döndü. |
| 09B, 09C, 10, 11 ve kasa regresyonları | Geçti | Mağaza günü, alış, ödeme ve iade, e-belge durumu, kasa sayım farkı ve yeniden açılış koşuları başarılı. 11 Chrome koşusunda bekleyen e-Fatura bağlantısı doğru satışı açtı. |
| Standart portlar | Geçti | Web 3000, API 5080 ve pencereli Chrome’da tek İşletme Yöneticisi. Temiz demo şubesinde stok 0 ve işlem yok. |

Her koşunun beklentisi, gözlemi, tam komutu, ortamı, commit ve değişiklik kümesi, gerçek çıkış kodu, süre ve kanıt yolu birlikte saklanır. Önceki denemeler korunur. [Koşu kaydı](../../artifacts/panel-12/kosular.md)

## Manuel kabul

Manuel kabul kullanıcıya aittir. Başlatıcı temiz sentetik PostgreSQL ortamı kullanır. Normal Google Chrome’da **Giriş yap → İşletme Yöneticisi** seçilir. **demo** şubesi seçili olmalıdır. Aynı portlardaki başlatıcı hazırsa mevcut oturumu kullanın. Yeniden başlatma temiz veritabanı açar.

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

### Terminal 3 · Hazırlık ve Chrome

```sh
curl --fail --silent --show-error http://127.0.0.1:5080/health/ready
open -a "Google Chrome" http://127.0.0.1:3000/panel
```

### Tarihler ve raporlar

9 Aralık 2026’da işlem kaydedilirse aşağıdaki tarihler kullanılır. Kabul daha sonra yapılırsa günlük raporda Mağaza Özeti’nin gösterdiği İstanbul iş günü seçilir.

| Rapor | Günlük adres |
| --- | --- |
| Satış ve İade | [09.12.2026](http://127.0.0.1:3000/panel/raporlar?sube=1&rapor=satis&donem=daily&baslangic=2026-12-09) |
| Tedarikçi Alımı | [09.12.2026](http://127.0.0.1:3000/panel/raporlar?sube=1&rapor=alim&donem=daily&baslangic=2026-12-09) |
| Stok ve Hareket | [09.12.2026](http://127.0.0.1:3000/panel/raporlar?sube=1&rapor=stok&donem=daily&baslangic=2026-12-09) |
| Kasa ve Ödeme | [09.12.2026](http://127.0.0.1:3000/panel/raporlar?sube=1&rapor=kasa&donem=daily&baslangic=2026-12-09) |
| Cari Ekstre | [Tedarikçi · 09.12.2026](http://127.0.0.1:3000/panel/raporlar?sube=1&rapor=cari&donem=daily&baslangic=2026-12-09&cari=supplier) |

- Aylık için referans `09.12.2026` seçildiğinde `01.12.2026–31.12.2026` görünür. Yıllık aynı referansla `01.01.2026–31.12.2026` görünür.
- Özel aralıkta başlangıç ve bitiş `09.12.2026` seçildiğinde günlük sonuçla eşleşir. `01.11.2026–07.11.2026` seçildiğinde bu temiz ortamın dönem hareketleri boştur. Bugünkü stok bölümü o an satılabilir parçaları göstermeye devam eder.

### İşlemler ve beklenen toplamlar

1. **Kasa** ekranında `2000,00` TL ile açılış yapın. **Stok → Ürün kartı aç** ile SKU `DEMO-12-01`, ad `Sentetik kolye ucu`, kategori `Kolye ucu`, milyem `925`, sabit satış fiyatı `1250,00` girin. **Cari Hesaplar** ekranında `Sentetik Tedarikçi 12` adlı tedarikçi açın.
2. **Cari Hesaplar → Alış belgelerini aç → Yeni alış belgesi** ile aynı ürün için dört satır girin. Fiziksel ve metal gramı sırayla `2,100`, `2,300`, `2,500` ve `2,700` yazın. Her satıra `800,00` TL maliyet, belgeye `0,00` TL nakit girin. Taslağı kaydedin, onaylayın ve teslim alın. Alım ve borç **3.200,00 TL**, stok **4**, kasa **2.000,00 TL**.
3. **Hızlı Satış** ekranında ilk iki barkodu (`BK-D000001`, `BK-D000002`) tek sepete ekleyin. Müşterisiz nakit satışla **2.500,00 TL** tahsil edin. Brüt ve net satış **2.500,00 TL**, satış adedi **1**, satış satırı **2**, stok **2**, kasa **4.500,00 TL**, tedarikçi borcu **3.200,00 TL**.
4. Özetten brüt satış tutarına tıklayın. Satış raporundaki **Satış detayı** bağlantısından tam iadeyi onaylayın. Aynı gün brüt satış **2.500,00 TL**, iade **2.500,00 TL**, net satış **0,00 TL**, stok **4**, fiziksel TL kasa **2.000,00 TL**, tedarikçi borcu **3.200,00 TL**, müşteri bakiyesi **0,00 TL**. POS, USD, EUR ve altın kasası bu örnekte sıfırdır.
5. Özetten sırasıyla net satış, alım, satılabilir stok, kasa tutarı ve tedarikçi borcuna gidin. **Asıl satış**, **Alım kaydı**, barkod, **Kasa kaydı/Kasa hareketi** ve **Ekstre kaydı** bağlantılarını açın. Raporlarda aynı şube ve tarih korunmalıdır. İkinci yetkili şube **demo-a-ek** boş açılır.

| Kimlik | Durum | Beklenen | Gözlenen | Koşu kaydı |
| --- | --- | --- | --- | --- |
| `M12-01–05` | Çalıştırılmadı | Yukarıdaki işlemler ve kaynak bağlantıları kullanıcının Chrome oturumunda doğrulanır. | Kullanıcı kabulü bekleniyor. | Komut, çıkış kodu ve süre uygulanamaz. |
