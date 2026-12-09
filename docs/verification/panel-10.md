# 10 · Döviz, karma ödeme, taksit ve has gram borcu

07, 08, 09 ve 09C doğrulama kayıtları incelendi. 09C için kayıttaki kullanıcı kabulü **Çalıştırılmadı**. 10’un otomatik koşuları 09C işlem zincirini yeniden doğrular. [07](panel-07.md) · [08](panel-08.md) · [09](panel-09.md) · [09C kabul kaydı](panel-09c.md#manuel-kabul)

## İşlevler

| İşlev ve kaynak | Girdi | Çıktı ve hata davranışı | İlgili doğrulama |
| --- | --- | --- | --- |
| [Döviz kasası](../../src/api/Payments/CurrencyStore.cs) · [Döviz ve POS paneli](../../src/web/app/panel/odemeler/payment-desk.tsx) | Şube, UUID istek anahtarı, mağaza alış veya satış yönü, USD/EUR, pozitif miktar ve panelde onaylanan kur. Kasa hareketi yetkisi ve açık iş günü. | Şube kuru, kaynak zamanı, sabit TL karşılığı ve ortak referanslı TL/döviz hareketleri. Tekrar 200. Geçersiz girdi 400. Yetkisiz 403. Bayat, eksik veya değişen kur, kasa durumu ve bakiye yetersizliği açıklayıcı 409. Ara yazım hatası 503 ve geri alma. | `T13-FX[*]`, `T13-AUTH`, `PANEL-10[USD]`, `PANEL-10[EUR]` |
| [Karma satış](../../src/api/Sales/SaleStore.cs) · [Ödeme önizlemesi ve satırları](../../src/api/Payments/SalePayments.cs) · [Hızlı Satış](../../src/web/app/panel/satis/quick-sale.tsx) | Onaylı barkod fiyatları, miktar/birim ve nakit, döviz veya banka/POS seçimi. Açık tutarda müşteri ve veresiye onayı. | Satış referansı, stok çıkışı, sabit TL karşılıklı ödeme satırları ve varsa cari borç tek işlemde. Döviz şubenin alış kuruyla çevrilir. Fazla ödeme, eksik onay ve değişen önizleme 409. Aynı istek özgün kaydı döndürür. | `T13-SALE[*]`, `PANEL-10[mixed]` |
| [POS kuralı](../../src/api/Payments/PaymentStore.cs) · [Taksit önizleme](../../src/web/app/panel/satis/split-payment.tsx) | İşletme Yöneticisi banka/POS, 1–36 arasında kapsayıcı taksit aralığı ve %0–100 komisyon girer. Satışta kart tutarı, kuralın banka/POS adı, taksit sayısı ve POS onayı girilir. | Aynı aralıkta oran değişirse yeni kural sürümü yazılır. Çakışan aralık 409. Satış, orijinal kural sürümünü ve iki ondalıklı komisyonu saklar. Müşteri borcu sepetin satış fiyatıyla hesaplanır. Onaylanan kart tutarı POS toplamına girer. Panelde reddedilen POS sonucu satışı engeller. | `T13-POS[1000TRY,2%,3]`, `T13-AUTH`, `PANEL-10[POS]` |
| [Has gram kapama](../../src/api/Payments/FineSettlementStore.cs) · [Altın partisi](../../src/api/Gold/GoldStore.cs) · [Cari ekstre ve kapama](../../src/web/app/panel/cari/fine-settlement.tsx) | Tedarikçinin pozitif has gram açılış kaynağı, UUID istek anahtarı ve en çok altı ondalıklı miktar. TL yönteminde güncel şube has gram **satış** kuru ve açık TL kasası. Fiziksel yöntemde kullanılabilir altın partisi ve altın yönetimi izni. | Borç aynı birimde azalır. TL yöntemi kasa çıkışı ve kullanılan kuru kaydeder. Fiziksel yöntem lotun kalan has gramını azaltır. Ekstre borç kaynağı, ödeme birimi ve ilgili harekete bağlanır. TL cari bakiyesi bağımsızdır. Kaynak borç, bakiye veya kur engeli 409. Eşzamanlı yazımlar aynı şube kilidinde sıralanır. | `T13-FINE[*]`, `PANEL-10[cash]`, `PANEL-10[gold]` |
| [Tam iade](../../src/api/Sales/SaleStore.cs) · [Ters ödeme hareketleri](../../src/api/Payments/SalePayments.cs) | Asıl satış referansı, bugünün açık kasası ve iade yetkisi. Kart bulunan satışta panelde POS iade onayı. | Stok geri gelir. Özgün TL, USD, EUR ve POS tutarları ters yazılır. Sonraki TL tahsilatları nakit olarak iade edilir ve açık cari tutar kapatılır. Aynı karma iade aynı referansı döndürür. POS onayı eksikse ya da TL/döviz yetersizse 409 ve sıfır yazım. | `T13-REFUND[*]`, `T13-SALE[credit]`, `T13-POS[1000TRY,2%,3]`, `S06-*`, `A07-*` |
| [013 migration](../../db/migrations/013_commerce_payments.sql) | Boş veritabanı için 001–013 zinciri. Mevcut şemada 012 sonrası 013. | Dört şube kapsamlı tablo ve RLS. Eski satış, kasa ve alış/iade referansları korunur. | `T13-MIGRATION[empty]`, `T13-MIGRATION[existing]`, `T12-*` |

POS ekranında operatör kasa terminalindeki onay sonucunu beyan eder. Gerçek kart çekimi ve banka bağlantısı ayrı kapsamdır.

## Otomatik doğrulama

| Grup | Son durum | Beklenen ve gözlenen | Kanıt |
| --- | --- | --- | --- |
| PostgreSQL/API | 133 Geçti | 27 yeni kontrol, 13 adet 09C, önceki nakit ve vadeli satış, iade, cari, altın ve fiyat sözleşmeleri geçti. Boş ve mevcut şema, kur/izin/bakiye hataları, yinelenen ve eşzamanlı istekler ile kontrollü ara yazım hatalarında geri alma geçti. | [PostgreSQL koşuları](../../artifacts/panel-10/postgres-regression/index.json) |
| Panel | 19 Geçti | Altı 10 senaryosu, 09C’nin iki ekran boyutu ve tedarikçi iadesi, satış, cari, altın ve fiyat panelleri normal Chrome’da geçti. | [Ana koşu](../../artifacts/panel-10/browser-attempt-2/index.json) · [Cari ekranın son koşusu](../../artifacts/panel-10/browser-attempt-3/index.json) |
| Kamu TV ve vitrin | 10 Geçti | Yayın tutarı ve sürümü, güncellik, eksik fiyat, ekran boyutları, bağlantı dönüşü ve sağlayıcı regresyonları geçti. | [Kamu ekranları](../../artifacts/panel-10/public-browser-regression/index.json) |
| Standart portlar | Geçti | `T13-READY[3000,5080]`. Web ve API HTTP 200, tek İşletme Yöneticisi, temiz kasa/stok/cari ve taze USD/EUR. Çıkış 0, 1,448 sn. | [Hazırlık](<../../artifacts/panel-10/manual-ready-attempt-1/logs/T13-READY[3000,5080].log>) · [Başlatıcı](../../artifacts/panel-10/manual-standard/ortam.md) |

İlk derlemede eksik altın yazım metodu tamamlandı. Sandbox içindeki ilk migration denemesini PostgreSQL IPC erişimi engelledi. Test ayrı yerel kümede geçti. Kur değişikliği, satış onayında önizleme uyuşmazlığı olarak gösterilecek şekilde düzeltildi. Chrome denemelerinde seçim alanlarına açık etiketler bağlandı ve 09C taslak seçicisinin yüklenmesi beklendi. Bir 09C koşusu yeniden derlemeye denk geldi. Büyük cari ekran koşusu zaman aşımından sonra ayrı oturumda geçti. [Her kimlik için beklenen ve gözlenen sonuç, çıkış, süre ve önceki denemeler](../../artifacts/panel-10/kosular.md)

## Manuel kabul

Her senaryoya boş, sentetik bir veritabanıyla başlayın. Hazır oturumu ilk senaryo için kullanabilirsiniz. Sonraki senaryoda Terminal 2 komutunu yeniden çalıştırın. Başlatıcı 3000/5080 portlarında yalnız mevcut Bilsoft oturumunu sahiplik kontrolüyle kapatıp temiz bir veritabanı açar. Başlattığınız terminali açık tutun. Ctrl+C ile o sentetik ortamı kapatabilirsiniz.

### Terminal 1 · Derleme gerektiğinde

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

### Terminal 2 · Her senaryo için temiz ortam

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual --payments
```

### Terminal 3 · Normal Chrome

```sh
curl --fail --silent --show-error http://127.0.0.1:5080/health/ready
open -a "Google Chrome" http://127.0.0.1:3000/panel
```

**Giriş yap → İşletme Yöneticisi**. Sentetik hesap parola istemez. Şube **demo**. [Mağaza Özeti](http://127.0.0.1:3000/panel) · [Kasa](http://127.0.0.1:3000/panel/kasa) · [Döviz ve POS](http://127.0.0.1:3000/panel/odemeler) · [Stok](http://127.0.0.1:3000/panel/stok) · [Hızlı Satış](http://127.0.0.1:3000/panel/satis) · [Cari Hesaplar](http://127.0.0.1:3000/panel/cari) · [Hurda ve Altın Kasası](http://127.0.0.1:3000/panel/altin) · [API hazırlığı](http://127.0.0.1:5080/health/ready)

### M10-01 · USD

| Adım | Beklenen |
| --- | --- |
| **Kasa → Kasayı aç**, `5000,00`. | Fiziksel TL **5.000,00**, POS **0,00**, stok **0**, cari boş. |
| **Döviz ve POS → Mağaza müşteriden döviz alır → USD**, miktar `100`, kur **34,00**. **Döviz işlemini kaydet**. | USD **100,00**, EUR **0,00**, TL **1.600,00**. Kur zamanı ve **3.400,00 TL** aynı referansla görünür. |
| **Mağaza müşteriye döviz satar → USD**, miktar `40`, kur **35,00**. Kaydedin. | USD **60,00**, TL **3.000,00**, net TL **−2.000,00**. İkinci hareketin karşılığı **1.400,00 TL**. POS, stok ve cari hareketi yok. |

### M10-02 · EUR

| Adım | Beklenen |
| --- | --- |
| Temiz ortamda kasayı `5000,00` ile açın. | Fiziksel TL **5.000,00**, USD/EUR **0,00**, stok **0**, cari boş. |
| **Mağaza müşteriden döviz alır → EUR**, `50` × **37,00**. | EUR **50,00**, TL **3.150,00**. Alım karşılığı **1.850,00 TL**. |
| **Mağaza müşteriye döviz satar → EUR**, `20` × **38,00**. | EUR **30,00**, TL **3.910,00**, net TL **−1.090,00**. Satış karşılığı **760,00 TL**. USD, POS, stok ve cari hareketi yok. |

### M10-03 · Karma satış ve tam iade

| Adım | Beklenen |
| --- | --- |
| Kasayı `5000,00` ile açın. **Stok → Ürün kartı aç**. SKU `DEMO-10-KARMA`, ad `Sentetik kolye`, kategori `Kolye`, milyem `925`, sabit fiyat `1250,00`. Aynı kartı **Stok girişi** ile iki kez ekleyin. Her parça için fiziksel ve metal ağırlık `2,500`. **Parçayı stoka al**. | İki farklı stok barkodu, satılabilir stok **2**. TL **5.000,00**, POS ve USD/EUR **0,00**, cari boş. |
| **Hızlı Satış**’ta iki barkodu ayrı ayrı yazıp Enter’a basın. **Karma ödeme / taksit**. İlk bileşenin yöntemi **Döviz**, birimi **USD**, miktarı `25`. **Ödeme bileşeni ekle**, ikinci bileşen **TL nakit**, miktar `1650`. **Ödemeleri hesapla**. | Sepet **2.500,00 TL**. Önizlemede **25 USD × 34,00 = 850,00 TL**, **1.650,00 TL** nakit, cari **0,00 TL**. |
| **Satışı onayla → Satış detayı**. İki ödeme hareketi bağlantısını ve **Kasa** ekranını kontrol edin. | Satışta **2 ödeme satırı**. USD **25,00**, TL **6.650,00**, POS **0,00**, stok **0**, cari boş. Ödeme hareketleri aynı satış referansını taşır. |
| Satış detayında **Tam iadeyi onayla**. | USD **0,00**, TL **5.000,00**, stok **2**, cari boş. İade, kayıtlı **25 USD** ve **1.650,00 TL** üzerinden görünür. |

### M10-04 · Taksit

| Adım | Beklenen |
| --- | --- |
| Temiz kasayı `2000,00` ile açın. **Döviz ve POS → POS komisyon kuralları**. Banka/POS `Sentetik Banka`, en az `2`, en çok `6`, komisyon `2,00`. **Komisyon kuralını kaydet**. | Kural sürümü **1**. Fiziksel TL **2.000,00**, POS **0,00**, cari boş. |
| Stokta `DEMO-10-POS` kartı, milyem `925`, sabit fiyat `1000,00` ve bir `2,500` gram parça oluşturun. Hızlı Satış’ta barkodu okutun. **Karma ödeme / taksit → Kart / POS**. Banka **Sentetik Banka**, kart `1000`, taksit `3`. **Ödemeleri hesapla**. | Önizleme kart **1.000,00 TL**, **3 taksit**, banka komisyonu **20,00 TL**, satış toplamı **1.000,00 TL**. Stok **1**. |
| **POS işlem sonucu → Onaylandı → Satışı onayla**. Kasa’nın **Kart/POS toplamı** alanına bakın. | POS **1.000,00 TL**, fiziksel TL **2.000,00**, stok **0**, cari boş. Detayda kural sürümü **1**, komisyon **20,00 TL**, POS onayı görünür. |

### M10-05 · Has gram borcunu TL ile kapama

| Adım | Beklenen |
| --- | --- |
| Temiz kasayı `13000,00` ile açın. Cari Hesaplar’da `Sentetik Has Tedarikçi` tedarikçi kartını oluşturup ekstreyi seçin. **Açılış bakiyesi → Has gram → Borç**, `8,900000`, **Açılışı kaydet**. | Has gram borcu **8,900000 g**, TL cari **0,00**, fiziksel TL **13.000,00**, altın **0,000000 g**, stok **0**. |
| **Has gram borcu kapama → Kaynak has gram borcu → TL karşılığıyla ödeme**. Has gram `2,000000`, gösterilen kur **5.050,00 TL/has g**, **Has gram ödemesini kaydet**. | Kalan **6,900000 has g**, TL kasa **2.900,00** ve hareket **10.100,00 TL**. TL cari **0,00**, altın **0,000000 g**, stok **0**. Ekstrede kaynak açılış ve TL hareketi bağlantısı var. |

### M10-06 · Has gram borcunu fiziksel altınla kapama

| Adım | Beklenen |
| --- | --- |
| Temiz kasayı `2000,00` ile açın. Cari Hesaplar’da `Sentetik Has Tedarikçi` tedarikçi ve `Sentetik Hurda Müşterisi` müşteri kartlarını açın. Tedarikçiye **Has gram → Borç** açılışı `8,900000` girin. | Tedarikçi has gram borcu **8,900000 g**, TL cari **0,00**, fiziksel TL **2.000,00**, altın **0,000000 g**, stok **0**. |
| **Hurda ve Altın Kasası → Hurda alımı**. Müşteriyi seçin. Fiziksel ve metal ağırlık `5,000`, milyem `1000`, anlaşılan bedel `800,00`. **Hesabı göster → Hurda alımını onayla**. | Kaynak parti **5,000000 has g**, TL kasa **1.200,00**. Tedarikçi borcu **8,900000 g**, satılabilir stok **0**. |
| Tedarikçi ekstresinde **Has gram borcu kapama → Fiziksel altınla ödeme**. Kaynak partiyi seçin. Has gram `2,000000`, **Has gram ödemesini kaydet**. | Borç **6,900000 has g**, parti ve altın kasası **3,000000 has g**. TL kasa **1.200,00**, TL cari **0,00**, stok **0**. Ekstre kaynak borcu, parti ve altın hareketini gösterir. |

### Kabul sonucu

**9 Aralık 2026 · 10 kabul senaryoları Geçti.** Kullanıcının yetkilendirmesiyle altı senaryo, standart 3000/5080 portlarında ayrı temiz PostgreSQL 18.6 veritabanlarında, 1366×768 boyutunda pencereli Google Chrome 158.0.8127.109 ve Playwright 1.65.1 ile uygulandı. Stok ve cari hazırlığı dahil bütün işlemler İşletme Yöneticisiyle panel formlarından yapıldı. Sayısal sonuçlar panel görünümleri ve salt okunur API karşılaştırmalarıyla doğrulandı.

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre (sn) | Kanıt |
| --- | --- | --- | --- | ---: | ---: | --- |
| `M10-01[100USD@34,40USD@35]` | Geçti | USD +60, TL −2.000,00. | USD alımı 100 × 34,00 ve satımı 40 × 35,00. USD 60 ve TL 3.000,00. | 0 | 5.195 | [Koşu](<../../artifacts/panel-10/manual-acceptance/attempt-1/logs/M10-01[100USD@34,40USD@35].log>) · [Ekran](<../../artifacts/panel-10/manual-acceptance/attempt-1/evidence/M10-01[100USD@34,40USD@35]/tl-kasa.png>) |
| `M10-02[50EUR@37,20EUR@38]` | Geçti | EUR +30, TL −1.090,00. | EUR alımı 50 × 37,00 ve satımı 20 × 38,00. EUR 30 ve TL 3.910,00. | 0 | 4.133 | [Koşu](<../../artifacts/panel-10/manual-acceptance/attempt-1/logs/M10-02[50EUR@37,20EUR@38].log>) · [Ekran](<../../artifacts/panel-10/manual-acceptance/attempt-1/evidence/M10-02[50EUR@37,20EUR@38]/tl-kasa.png>) |
| `M10-03[25USD@34,1650TRY]` | Geçti | TL +1.650,00, USD +25, stok −2. Tam iade önceki durumu geri yükler. | Satış 2.500,00 TL. İki ödeme satırı, USD 25, TL 6.650,00, stok 0. Tam iadede USD 0, TL 5.000,00, stok 2. | 0 | 4.558 | [Koşu](<../../artifacts/panel-10/manual-acceptance/attempt-1/logs/M10-03[25USD@34,1650TRY].log>) · [Ekran](<../../artifacts/panel-10/manual-acceptance/attempt-1/evidence/M10-03[25USD@34,1650TRY]/tam-iade.png>) |
| `M10-04[1000TRY,2%,3]` | Geçti | POS 1.000,00 TL, komisyon 20,00 TL, fiziksel nakit farkı 0. | 3 taksit, 20,00 TL komisyon, 1.000,00 TL POS. Fiziksel TL 2.000,00 ve stok 0. | 0 | 4.510 | [Koşu](<../../artifacts/panel-10/manual-acceptance/attempt-1/logs/M10-04[1000TRY,2%,3].log>) · [Ekran](<../../artifacts/panel-10/manual-acceptance/attempt-1/evidence/M10-04[1000TRY,2%,3]/pos-satis.png>) |
| `M10-05[TL,2.000000]` | Geçti | Borç 6,900000 has g. Yalnız fiziksel TL değişir. | Borç 8,900000 → 6,900000 has g. TL 13.000,00 → 2.900,00, altın 0, TL cari 0. | 0 | 4.020 | [Koşu](<../../artifacts/panel-10/manual-acceptance/attempt-1/logs/M10-05[TL,2.000000].log>) · [Ekran](<../../artifacts/panel-10/manual-acceptance/attempt-1/evidence/M10-05[TL,2.000000]/borc-kapama.png>) |
| `M10-06[altın,2.000000]` | Geçti | Borç 6,900000 has g. Yalnız kaynak altın partisi değişir. | Borç 8,900000 → 6,900000 has g. Kaynak parti 5 → 3 has g. Fiziksel ödeme sırasında TL 1.200,00 ve TL cari 0. | 0 | 4.614 | [Koşu](<../../artifacts/panel-10/manual-acceptance/attempt-1/logs/M10-06[altın,2.000000].log>) · [Ekran](<../../artifacts/panel-10/manual-acceptance/attempt-1/evidence/M10-06[altın,2.000000]/borc-kapama.png>) |

[Adım kanıtları, tam komutlar, değişiklik kümesi ve son ortam](../../artifacts/panel-10/manual-acceptance/sonuclar.md)
