# 08 · Hurda altın alımı, takas ve altın kasası

07 manuel kabulü kullanıcı bildirimiyle **Geçti** olarak kaydedildi. Hurda ve takas işlemleri doğrulanmış şube oturumunu, ortak kasa kilidini, satış ve iade stok yazımını ve kaynak satışa bağlı cari tahsilatı kullanır. [01 rol matrisi](panel-03.md#01-ticari-rol-matrisi) · [04 stok](panel-04.md) · [05 kasa](panel-05.md) · [06 satış ve iade](panel-06.md) · [07 cari ve kabul](panel-07.md#standart-port-kabul-koşusu)

## İşlev sözleşmeleri

| İşlev | Girdi | Çıktı ve hata davranışı | Test |
| --- | --- | --- | --- |
| [Hurda ve takas önizlemesi](../../src/api/Gold/GoldEndpoints.cs) · [Altın paneli](../../src/web/app/panel/altin/gold-desk.tsx) | Şubenin müşteri kartı, en fazla üç ondalıklı fiziksel ve metal gram, 1–1000 milyem, pozitif anlaşılan TL bedeli, takasta barkod. | 200 ve has gram, yapılandırılmış TL/has gram fiyatı, referans bedeli, takasta ürünün kayıtlı satış fiyatı ve farkı. Geçersiz tartım 400, yanlış şube veya bulunamayan parça 404, satılmış parça 409, alış referansı eksikse 503. | `G08-PURCHASE[800,2.500,750]`, `G08-INPUT[*]`, `PANEL-GOLD-TRADE[*]` |
| [Nakit hurda alımı](../../src/api/Gold/GoldStore.cs) · [TL kasa yazımı](../../src/api/Cash/CashStore.cs) | Önizleme girdileri, kullanılan referans fiyat, UUID istek anahtarı, bugünün açık kasası ve hurda alım izni. | 201 ve fiziksel hurda partisi, kaynaklı has gram girişi, anlaşılan bedelde TL çıkışı. PostgreSQL işlemi stok ve kasa değişikliklerini birlikte yazar. Aynı istek 200, aynı anahtarla farklı girdi veya kapalı kasa 409. Hurda alımı müşterinin TL ve has gram carisine yazım yapmaz. | `G08-PURCHASE[800,2.500,750]`, `G08-CASH[closed]`, `G08-RACE[purchase-retry]` |
| [Hurda stoku ve altın kasası](../../src/api/Gold/GoldStore.cs) · [007 migration](../../db/migrations/007_gold_trade.sql) | Şube üyeliği. Hurda çıkışı için yönetim izni, eldeki parti, istek anahtarı ve gerekçe. | Tartım kaydı fiziksel partiyi, hareket tablosu has gram bakiyesini gösterir. Bakiye girişler eksi çıkış ve iadeler olarak yalnız hareketlerden toplanır. 201 ve kaynaklı tam parti çıkışı, aynı istekte 200. Elde olmayan parti 409. Çıkış, fiilen elden çıkan hurdayı düşer. TL’ye veya müşteri carisine işlem eklemez. | `G08-PURCHASE[800,2.500,750]`, `G08-SCRAP[withdrawn]`, `PANEL-GOLD-PURCHASE[*]` |
| [Takas](../../src/api/Gold/GoldStore.cs) · [Ortak satış ve stok yazımı](../../src/api/Sales/SaleStore.cs) | Hurda girdileri, barkod, satış ve alış fiyat onayı, müşteri, UUID, takas ve satış izinleri. Nakit, pozitif fark için cari veya eşit tutarda farksız kayıt seçilir. | 201 ve aynı referansa bağlı hurda partisi, tek has gram girişi, satış ve stok çıkışı. Pozitif/negatif nakit farkı bir TL hareketi, vadeli fark satışa bağlı TL borcu yazar. Eşit tutarda TL hareketi oluşmaz. Uygunsuz yöntem 400, eski fiyat/satılmış parça/kapalı kasa 409, ara DB hatası 503 ve tamamı geri alınır. | `G08-TRADE[*]`, `G08-PRICE`, `G08-RACE[*]`, `G08-ROLLBACK[*]` |
| [Takas iadesi](../../src/api/Gold/GoldStore.cs) · [Cari ekstre](../../src/api/Accounts/AccountStore.cs) | Asıl takas referansı, şube yöneticisinin iade izni, ürünün fiziksel teslim onayı, açık kasa, ekrandaki net TL ve ters cari tutar onayı. | 201. Barkodlu parça stoka döner, eldeki hurda müşteriye çıkar. Fiilen alınan nakit iade edilir, mağazanın ödediği fark geri alınır ve açık borç ters kayıtla kapanır. Tahsilat değişmişse 409 ve yeni önizleme gerekir. Kullanılmış hurda, ikinci ters hareket veya fiziken uygun olmayan parça 409. Aynı onay anahtarı güvenli biçimde 200 döner. | `G08-REVERSE[*]`, `G08-SCRAP[withdrawn]`, `G08-ROLLBACK[reverse]` |

Has gram hesabı `metal gram × milyem ÷ 1000` olup altı ondalık haneyle döner. Alış referans fiyatı `GoldTrade__PurchasePriceTryPerFineGram` ayarından okunur. Manuel fixture **800,00 TL / has g** kullanır. **1,875000 g** için referans hesap **1.500,00 TL**’dir. Müşteriyle anlaşılan tutar ödeme veya takas farkını belirler. Kullanılan referans fiyatı ve anlaşılan tutar işlemde saklanır.

Yeni altın yazım izinleri mevcut üyeliklerde varsayılan kapalıdır. Alım `can_buy_gold`, takas `can_exchange_gold` ve mevcut satış izni, hurda çıkışı `can_manage_gold`, takas iadesi ise `can_manage_gold` ve mevcut satış iade izni ister. Sıfır fark dahil ticari işlemler bugünün açık İstanbul kasasını gerektirir. Hurdanın fiziksel çıkışı kasa gününden bağımsızdır.

[PostgreSQL/API senaryoları](../../tests/integration/postgres_gold.py) · [Chrome senaryoları](../../tests/e2e/gold_screens.mjs)

## Manuel kabul

Mevcut `panel_fixture.py` temiz, geçici bir PostgreSQL kümesi ve sentetik HTTPS kimlik sağlayıcısı açar. Başlatıcı 3000/5080 portlarındaki önceki Bilsoft oturumunu sahiplik denetimiyle kapatır. Yabancı dinleyicinin portu ve PID’si raporlanır. Her bağımsız senaryo için Terminal 2 komutuyla temiz ortam başlatın. Hazır ortamla ilk senaryoya Terminal 3’ten başlayabilirsiniz.

**Terminal 1 · Derleme**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

**Terminal 2 · Geçici kabul ortamı**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual
```

**Terminal 3 · Ayrı Chrome oturumu**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
node src/web/node_modules/playwright/cli.js open --channel chrome --ignore-https-errors http://127.0.0.1:3000/panel/altin
```

Chrome komutu sentetik sağlayıcının yerel HTTPS sertifikasını kabul eder. [Hurda ve Altın Kasası](http://127.0.0.1:3000/panel/altin) · [Stok](http://127.0.0.1:3000/panel/stok) · [TL Kasa](http://127.0.0.1:3000/panel/kasa) · [Cari Hesaplar](http://127.0.0.1:3000/panel/cari) · [Hızlı Satış](http://127.0.0.1:3000/panel/satis) · [API hazırlığı](http://127.0.0.1:5080/health/ready)

| Sentetik hesap | 08 erişimi |
| --- | --- |
| A · Şube yöneticisi | `demo` şubesinde hazırlık, hurda alımı ve çıkışı, takas, cari tahsilat ve takas iadesi. |
| A · Kasiyer | `demo` şubesinde hurda alımı, takas ve takas farkı tahsilatı. |
| A · Stok görevlisi | `demo` şubesinde ürün kartı ve barkodlu parça hazırlığı. |
| A · Salt okuma | `demo` şubesinin hurda stokunu ve altın kasasını okur. |
| B · Makas yöneticisi | `demo-b` şubesine erişir. `demo` özel kaydı 404 döner. |

### Ortak başlangıç

**A · Şube yöneticisi** ile `demo` şubesinde **2.000,00 TL** kasa açın. Cari Hesaplar’da **Sentetik Hurda Müşterisi** kartını oluşturun. Stok ekranında `DEMO-YUZ-08`, **Altın yüzük**, **Yüzük**, **585 milyem**, satış fiyatı **1.250,00 TL** ürün kartını oluşturun. Aynı karta **2,500 g** fiziksel ve metal ağırlıklı tekil stok girişi yapın ve barkodu kopyalayın.

Hurda ve Altın Kasası ekranında müşteri olarak bu kartı seçin. Her senaryoda hurda için **2,750 g fiziksel**, **2,500 g metal** ve **750 milyem** girin. **Hesabı göster** adımında **1,875000 g** has gram ve **1.500,00 TL** referans hesabı görünür.

| Kimlik | Uygulanacak adım | Satılabilir stok | Elde hurda | Altın kasası (has g) | TL kasa | Müşteri TL borcu | Müşteri has gram |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `M08-01` | Ortak hazırlık. | 1 | 0 | 0,000000 | 2.000,00 | 0,00 | 0,000000 |
| `M08-02[800]` | **Nakit hurda alımı** seçin. Anlaşılan bedel **800,00 TL**. Hesabı gösterip **Hurda alımını onayla** seçin. | 1 | 1 | 1,875000 | 1.200,00 | 0,00 | 0,000000 |
| `M08-03[800,nakit]` | Temiz ortamda **Takas** seçin, barkodu okutun, bedel **800,00 TL**, **Müşteri nakit öder**. | 0 | 1 | 1,875000 | 2.450,00 | 0,00 | 0,000000 |
| `M08-03[800,cari]` | Temiz ortamda aynı takası **Müşteri carisine yaz** ile kaydedin. Takas referansını kopyalayın. | 0 | 1 | 1,875000 | 2.000,00 | 450,00 | 0,000000 |
| `M08-03[1500,nakit]` | Temiz ortamda takas, bedel **1.500,00 TL**, **Mağaza nakit öder**. | 0 | 1 | 1,875000 | 1.750,00 | 0,00 | 0,000000 |
| `M08-03[1250,farksız]` | Temiz ortamda takas, bedel **1.250,00 TL**, **Fark yok**. TL kasasında hareket oluşmaz. | 0 | 1 | 1,875000 | 2.000,00 | 0,00 | 0,000000 |

Her alım/takas sonunda altın kasası bir hurda giriş hareketi gösterir. Hurda stokundaki fiziksel parti ile hareketin kaynak referansı aynıdır.

### Takas iadesi ve hurda çıkışı

| Kimlik | Adım | Satılabilir stok | Elde hurda | Altın kasası (has g) | TL kasa | Müşteri TL borcu | Müşteri has gram |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `M08-04[150]` | **800,00 TL hurda ile cari takas** senaryosundan devam edin. Cari Hesaplar’da açık satıştan **150,00 TL** tahsil edin. | 0 | 1 | 1,875000 | 2.150,00 | 300,00 | 0,000000 |
| `M08-04[iade]` | Yöneticiyle Takas İadesi bölümüne asıl takas referansını girin. Önizlemede **150,00 TL çıkış**, **300,00 TL kapanacak borç**. Fiziksel teslimi işaretleyip onaylayın. | 1 | 0 | 0,000000 | 2.000,00 | 0,00 | 0,000000 |
| `M08-05[çıkış]` | Ayrı **800,00 TL nakit takas** senaryosunda yöneticiyle Hurda Stoku → Hurda Çıkışı, partiyi seçip **Sentetik rafineri teslimi** gerekçesiyle çıkış kaydedin. | 0 | 0 | 0,000000 | 2.450,00 | 0,00 | 0,000000 |
| `M08-05[iade-ret]` | Aynı takası iade bölümünde açın. **Hurda partisi elde değil** bildirimi görülür. | 0 | 0 | 0,000000 | 2.450,00 | 0,00 | 0,000000 |

### Standart port kabul sonucu

**`M08-KABUL[kullanıcı]` · Geçti.** Beklenen sonuç 08’in kullanıcı tarafından manuel kabul edilmesiydi. Kullanıcı 4 Aralık 2026’da 08 manuel kabulünün geçtiğini bildirdi. Bu kayıt için komut, çıkış kodu ve süre uygulanamaz.

**4 Aralık 2026 · Kullanıcının isteğiyle standart portlardaki panelde kabul senaryoları çalıştırıldı ve Geçti.**
Altı bağımsız senaryo, **20 Chrome adımı** ve **6 salt okunur PostgreSQL doğrulaması** tamamlandı. Her senaryo
2.000,00 TL açık kasa ve 1 satılabilir parçayla başladı. Cari takasın iadesinde 150,00 TL nakit ve 300,00 TL ters cari
hareket oluştu. Hurda elden çıkmışken iade 409 döndürdü ve kayıtlar korundu. İlk tarayıcı seçicisi aynı 1.500,00 TL tutarını
gösteren iki alanı ayıramadı. Kontrol ilgili alan başlığına bağlandı ve altı senaryo yeniden geçti.
[Adım bazında kabul raporu](../../artifacts/panel-08/standard-acceptance.md) ·
[Son PostgreSQL özeti](../../artifacts/panel-08/standard-acceptance-attempt-2/evidence/account/postgresql-final.json)

## Otomatik doğrulama

[Test kimlikleri, beklentiler, gözlemler, süreler ve tekrar kayıtları](../../artifacts/panel-08/kosular.md). Koşu loglarında tam komut, gerçek çıkış kodu, ortam, Git tabanı ve değişiklik kümesi yer alır.

### Migration

`G08-MIGRATION[empty]` boş PostgreSQL’de 001–007 zincirini ve iki boş, RLS korumalı altın tablosunu doğruladı. `G08-MIGRATION[existing]` 07 veritabanına 007’yi uyguladı. Eski stok, fiyat, TL kasa, cari ve satış verileri korundu. Eski 07 satışına normal tam iade yapıldı ve yeni altın izinleri varsayılan kapalı kaldı.

### Yetki, tekrar, eşzamanlılık ve geri alma

`G08-AUTH` oturumsuz 401, salt okuma ve kasiyerin iade denemesi 403, şube dışı hareketler 404 ve uygulama rolünde RLS ile sıfır çapraz şube satırı gördü. Satışla takas aynı son ürünü eşzamanlı istediğinde bir satış ve bir kasa hareketi yazıldı. Eşzamanlı aynı alım ve takas anahtarı 201/200 döndürdü. Girdi değişince 409 alındı. Stok, altın, TL kasa, cari ve iade yazımlarına yerleştirilen hata tetikleyicileri 503 üretti. İşlem içindeki ara kayıtlar görüldü ve kalıcı sayaçlar korundu.

### Stok, kasa, cari, satış, iade ve kamu fiyat regresyonları

Tam koşuda **146 adımın 145’i Geçti**. Mevcut stok, kasa, cari, satış, iade, oturum ve kamu fiyat senaryolarının tamamı geçti. İlk 1366×768 takas tarayıcı koşusu iade onay kutusunun yatay taşmasını yakaladı. Bu denemede tam koşunun gerçek çıkışı **1**, süre **396,003 sn**. Önceki denemeler koşu tablosunda yer alır. [Tam regresyon logu](../../artifacts/panel-08/full-attempt-1.log) · [İlk dar ekran kanıtı](<../../artifacts/panel-08/browser-attempt-1/logs/PANEL-GOLD-TRADE[1366x768].log>)

```sh
env PLAYWRIGHT_CHANNEL=chrome DOTNET_CLI_HOME=/tmp/bilsoft-08-cli NuGetAudit=false npm_config_offline=true npm_config_audit=false python3 -B tests/verify.py --output artifacts/panel-08/full-attempt-1
```

### Yerel port yönetimi

`G08-PORT[foreign]` geçici yabancı dinleyicinin PID’sini bildirdi. Dinleyici yeni bağlantı kabul etmeye devam etti. `G08-PORT[3000,5080]` önceki Bilsoft başlatıcısının kapanışını ve aynı portlarda yeni Bilsoft süreçlerini doğruladı. Panel ve API hazırlık ucu 200, oturumsuz özel altın uçları 401 döndürdü.

### Son teslim doğrulaması

Yatay taşma iade onay kutusunun boyutu düzeltilerek giderildi. Son üretim derlemesi, 1366×768 ve 1920×1080 boyutlarında hurda alımı ve takas/iade senaryoları ve standart portlarda yeniden başlatma **Geçti**. Tam paketteki 146 adımın son durumlarının tamamı **Geçti**. Bu sayıya tekrar çalıştırılan başarısız tarayıcı örneğinin son sonucu dahildir. [Son teslim koşusu](../../artifacts/panel-08/delivery-attempt-1/index.json) · [Chrome iade onayı](<../../artifacts/panel-08/delivery-attempt-1/browser/PANEL-GOLD-TRADE[1366x768]/iade-onayi.png>) · [Açık manuel başlatıcı](../../artifacts/panel-08/delivery-attempt-1/launcher.log)

`G08-MANUAL[clean]` son açık ortamda sentetik yöneticiyle giriş yaptı. Altın kasası, hurda stoku, takı stoku ve cari kartlar boştu. TL kasası açılmamıştı ve **800,00 TL / has g** alış referans fiyatı hazırdı. [Temiz ortam kanıtı](<../../artifacts/panel-08/closure-attempt-1/logs/G08-MANUAL[clean].log>)
