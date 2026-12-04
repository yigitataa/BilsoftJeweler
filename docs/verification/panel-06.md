# 06 · Barkodla hızlı satış ve tam iade

## İşlev sözleşmeleri

| İşlev | Girdi | Çıktı ve hata davranışı | Doğrulama |
| --- | --- | --- | --- |
| [Barkod arama ve şube stoğu](../../src/api/Inventory/InventoryStore.cs) · [Hızlı Satış paneli](../../src/web/app/panel/satis/quick-sale.tsx) | Seçili şube ve 04 etiketindeki barkod. Elle giriş ve Enter son ekli klavye tipi okuyucu aynı formu gönderir. | Ürün adı, kodu, milyem, fiziksel ve has gram, kartın sabit TL fiyatı ve parçanın satılabilirliği. Olmayan kod ve şube dışı arama 404, geçersiz kod 400, oturumsuz istek 401. Stok sayacı satılabilir parçaları sayar ve geçmiş fiziksel parça listesinde satılan parça işaretlenir. | `I04-RECEIPT`, `S06-AUTH`, `S06-DEMO`, `PANEL-SALE[*]` |
| [Nakit satış](../../src/api/Sales/SaleEndpoints.cs) · [Satış işlemi](../../src/api/Sales/SaleStore.cs) | `sales.create`, barkod, istek UUID’si ve ekranda onaylanan TL tutarı. | İlk kayıt 201. Sunucu kart fiyatını okuyup satış satırına sabitler ve tek işlemde stok çıkışı ile nakit tahsilatı yazar. Aynı şubede aynı kullanıcı, anahtar, normalleştirilmiş barkod ve tutarla tekrar 200 ve özgün satış cevabı. Değişen içerik, satılmış parça, değişen fiyat veya bugünün açık kasası yoksa 409. Geçersiz girdi 400, üye yetkisi yoksa 403, şube dışı 404, depo hatası 503. | `S06-DEMO`, `S06-PRICE`, `S06-AUTH`, `S06-RACE[*]`, `S06-ROLLBACK[sale_cash]` |
| [Asıl satış sorgusu ve tam iade](../../src/api/Sales/SaleStore.cs) · [Web geçidi](../../src/web/app/api/panel/branches/%5BbranchId%5D/sales/%5B%5B...resource%5D%5D/route.ts) | `sales.return`, seçili şubeye ait satış referansı. | Sorgu özgün satış ve varsa iade kaydını 200 ile verir. İlk iade 201, özgün tutar bugünün İstanbul açık kasasından düşer ve parça yeniden satılabilir. Asıl satış satırı ve geçmiş kapanış durur. Çift iade veya açık kasa sorunu 409, yetkisiz işlem 403, şube dışı veya bilinmeyen referans 404, depo hatası 503. | `S06-DEMO`, `S06-DAY[23:59:59→00:00]`, `S06-AUTH`, `S06-ROLLBACK[refund_cash]`, `PANEL-SALE[*]` |
| [005 migration](../../db/migrations/005_sales.sql) · [05 kasa yazımı](../../src/api/Cash/CashStore.cs) | Boş veritabanında 001–005 sırası veya 004 uygulanmış veritabanında 005. | Şube kapsamlı satış, satış satırı ve iade tabloları, tekil parçanın etkin satış bağlantısı ve stok hareketi referansı. Satış ve iade kimlikleri kasa hareketlerine doğrudan bağlıdır. 05 kasa kilidi, hareketler ve kapanış ile ortak işlem sırası sağlar. | `S06-MIGRATION[*]`, `S06-DEMO`, `S06-RACE[*]`, `C05-COMMERCE` |

HTTP uçları `/api/v1/admin/branches/{branchId}/sales` altında çalışır. `GET /sales` şubenin satış ve iade izinlerini, `POST /sales` satışın sonucunu verir. Yönetici `GET /sales/{saleId}` ile satışı bulur, `POST /sales/{saleId}/refund` ile tam iade yapar. TL girdileri ondalık metin olarak iletilir. İlk pilotta ödeme nakit, satış ve iade tek fiziksel parçadır.

## Otomatik doğrulama

macOS 15.8.3 arm64, .NET 10.0.404, Node.js 22.23.2, npm 10.9.8, PostgreSQL 18.6, Chrome 158.0.8127.91 ve Playwright 1.65.1. Her log tam komut, gerçek çıkış kodu, ortam, commit, değişiklik kümesi ve süreyi içerir. [Tüm koşular ve önceki denemeler](../../artifacts/panel-06/kosular.md)

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre (sn) | Kanıt |
| --- | --- | --- | --- | ---: | ---: | --- |
| `S06-MIGRATION[empty]` | Geçti | Boş DB’de 001–005, satış tablolarında RLS ve boş işlem sayaçları. | Üç RLS etkin satış tablosu ve dokuz boş sayaç. | 0 | 1.414 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-MIGRATION[empty].log>) |
| `S06-MIGRATION[existing]` | Geçti | 05 verileri, stok kartı, izinler, fiyat ve kapanış korunur. | 05 kapanışı, fiyat, izinler ve 04 parçası korundu. Barkodla 1.250,00 TL ve 2,3125 g. | 0 | 3.452 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-MIGRATION[existing].log>) |
| `S06-DEMO` | Geçti | 2000.00 → 3250.00 → 2000.00, stok 1 → 0 → 1, tekrar ve çift iade kontrolleri. | Stok 1 → 0 → 1, kasa 2.000,00 → 3.250,00 → 2.000,00 TL. Özgün tekrar 200. Yeni anahtar, çift iade ve kapalı kasa 409. Bir satış, bir satış satırı, bir iade, üç stok hareketi ve iki kasa hareketi kaldı. | 0 | 1.710 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-DEMO.log>) |
| `S06-AUTH` | Geçti | Oturumsuz 401, yetkisiz 403, şube dışı 404 ve RLS izolasyonu. | 401, 403 ve A/B şubelerinde 404 doğrulandı. Bağlamsız ve yabancı şube SQL okumaları boş, doğrudan yetkisiz yazım 42501. | 0 | 1.632 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-AUTH.log>) |
| `S06-DAY[23:59:59→00:00]` | Geçti | Önceki satış bugünün kasasına özgün tutarla iade edilir. | 3 Aralık satışı 1.250,00 TL, kapanış 3.250,00 TL olarak korundu. 4 Aralık iadesi 1.250,00 TL, yeni kasa 750,00 TL. | 0 | 1.947 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-DAY[23:59:59→00:00].log>) |
| `S06-PRICE` | Geçti | Güncel kasa yoksa yazım yok. Fiyat değişiminde yeniden onay; aynı parça iadeden sonra satılabilir. | Açık kasa yokken 409. Değişen fiyat önce 409, onaylanınca 1.450,00 TL. İade sonrası yeni satış gerçekleşti ve eski iade bu satışı etkilemedi. | 0 | 2.037 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-PRICE.log>) |
| `S06-ROLLBACK[sale_cash]` | Geçti | Kasa tahsilat hatası stok çıkışını, satış satırını ve satışı geri alır. | PostgreSQL tetikleyicisi işlenmekte olan stok çıkışını gördü. 503 sonrası stok 1 ve satış, satır, tahsilat ve çıkış 0. Tekrar 201. | 0 | 1.641 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-ROLLBACK[sale_cash].log>) |
| `S06-ROLLBACK[refund_cash]` | Geçti | Nakit iade hatası stok geri girişini ve iadeyi geri alır. | Tetikleyici hazırlanmış stok geri girişini gördü. 503 sonrası stok 0, iade ve nakit çıkışı 0. Tekrar 201. | 0 | 1.784 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-ROLLBACK[refund_cash].log>) |
| `S06-RACE[two-terminals]` | Geçti | İki terminalin son parça isteğinden bir stok çıkışı, satış ve tahsilat. | İki istek aynı PostgreSQL kilidinde bekledi. 201/409 ile tek satış, tek stok çıkışı ve tek tahsilat. | 0 | 1.710 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-RACE[two-terminals].log>) |
| `S06-RACE[same-key]` | Geçti | Eşzamanlı aynı anahtar aynı cevabı ve tek satış oluşturur. | İki eşzamanlı istek 201/200 ve aynı satış cevabı. Tek satış ve tahsilat. | 0 | 1.737 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-RACE[same-key].log>) |
| `S06-RACE[sale-first]` | Geçti | Satış önce yazılırsa 3250.00 kapanışa dahil edilir. | Satış 201, kapanış 200 ve beklenen nakit 3.250,00 TL. | 0 | 2.448 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-RACE[sale-first].log>) |
| `S06-RACE[close-first]` | Geçti | Kapanış önce olursa satış 409, stok ve hareket sayaçları değişmez. | Kapanış 200 ve 2.000,00 TL. Satış 409, stok 1; satış, çıkış ve tahsilat 0. | 0 | 1.658 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/S06-RACE[close-first].log>) |
| `PANEL-SALE[1366x768]` | Geçti | Klavye barkodu, sabit fiyat, nakit satış, aynı anahtarla tekrar, tam iade ve kapalı kasada ret | Klavye barkodu ve ürün alanları doğrulandı. İlk yanıt kaybolduğunda panel aynı anahtarla 200 aldı. Stok, kasa, çift iade ve kapalı kasa adımları geçti. | 0 | 4.595 | [Koşu](<../../artifacts/panel-06/final-attempt-1/logs/PANEL-SALE[1366x768].log>) |
| `PANEL-SALE[1920x1080]` | Geçti | Klavye barkodu, sabit fiyat, nakit satış, aynı anahtarla tekrar, tam iade ve kapalı kasada ret | Aynı panel akışı büyük ekranda geçti. Stok 1 ve kapanış 2.000,00 TL. İki kasa hareketi. | 0 | 4.928 | [Koşu](<../../artifacts/panel-06/final-attempt-1/logs/PANEL-SALE[1920x1080].log>) |
| `S06-PORT[3000-5080]` | Geçti | Önceki Bilsoft başlatıcısı kapanır, standart portlarda Chrome akışı geçer ve temiz manuel ortam açılır. | Sahipliği doğrulanan eski başlatıcı çıkış 0 ile kapandı. Web ve API 200 verdi. Standart portlarda Chrome demo geçti ve temiz oturum açık. | 0 | 9.196 | [Koşu](<../../artifacts/panel-06/final-attempt-1/logs/S06-PORT[3000-5080].log>) |

### Stok regresyonu

04 kart, tekil giriş, barkod, etiket, RLS, geçersiz ağırlık ve hata geri alma koşuları geçti. İki Chrome boyutunda stok ekranı ve durumlar doğrulandı. [Koşu dizini](../../artifacts/panel-06/kosular.md#regression-attempt-2)

### Kasa regresyonu

05 açma, hareket, nakit/POS ayrımı, kuruş, mutabakat, eşzamanlı kapanış, gece yarısı ve işlem içi ticari yazım koşuları geçti. İki Chrome boyutunda kasa ve önceki açık gün ekranı doğrulandı. [Koşu dizini](../../artifacts/panel-06/kosular.md#regression-attempt-2)

### Oturum regresyonu

03 giriş, çıkış, kısa JWT, üretimde sentetik kimlik reddi, şube ayrımı ve makas yönetimi geçti. [Koşu dizini](../../artifacts/panel-06/kosular.md#regression-attempt-2)

### Kamu fiyat regresyonu

Duman, .NET, PostgreSQL, kamu API, TV, vitrin ve kontrollü GoldAPI koşularının son sonuçları geçti. WEB-02 ayrı tekrarda TV ve vitrinde 5100.00/v2 sonucunu verdi. [Koşu dizini](../../artifacts/panel-06/kosular.md#regression-attempt-2) · [WEB-02 tekrarı](../../artifacts/panel-06/public-browser-attempt-3/logs/WEB-02.log)

### Önceki denemeler

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre (sn) | Kanıt |
| --- | --- | --- | --- | ---: | ---: | --- |
| `WEB-02` | Kaldı | Aynı snapshot, 5100.00 / v2; her ekran en geç 10 sn | Node tarayıcı süreci çalışırken dış koşucu 55 saniyede zaman aşımına ulaştı. | 1 | 57.372 | [Koşu](<../../artifacts/panel-06/regression-attempt-2/logs/WEB-02.log>) |
| `S06-MIGRATION[empty]` | Bloke | Boş DB’de 001–005, satış tablolarında RLS ve boş işlem sayaçları. | macOS sandbox shmget çağrısını reddetti. | 77 | 0.672 | [Koşu](<../../artifacts/panel-06/sandbox-attempt-1/logs/S06-MIGRATION[empty].log>) |
| `S06-DEMO` | Kaldı | 2000.00 → 3250.00 → 2000.00, stok 1 → 0 → 1, tekrar ve çift iade kontrolleri. | Satış ve iade yazıldı. Koşucu kapanış gözlemindeki Python set nesnesini JSON’a yazamadı. | 1 | 1.529 | [Koşu](<../../artifacts/panel-06/api-attempt-1/logs/S06-DEMO.log>) |
| `PANEL-SALE[1366x768]` | Kaldı | Klavye barkodu, sabit fiyat, nakit satış, aynı anahtarla tekrar, tam iade ve kapalı kasada ret | Barkodla birlikte render edilen ürün adında testin tam metin seçicisi zaman aşımına uğradı. | 1 | 33.406 | [Koşu](<../../artifacts/panel-06/regression-attempt-1/logs/PANEL-SALE[1366x768].log>) |
| `PANEL-SALE[1920x1080]` | Kaldı | Klavye barkodu, sabit fiyat, nakit satış, aynı anahtarla tekrar, tam iade ve kapalı kasada ret | Aynı tam metin seçicisi büyük ekranda zaman aşımına uğradı. | 1 | 33.176 | [Koşu](<../../artifacts/panel-06/regression-attempt-1/logs/PANEL-SALE[1920x1080].log>) |

Geçici PostgreSQL koşusu yerel izinle tekrarlandı. Demo kapanışında referanslar JSON’a liste olarak kaydedildi. Chrome tekrarında barkod yanıtı ve ürün adı ayrı doğrulandı. Zaman aşımına uğrayan kamu fiyat senaryosu tek başına yeniden çalıştırıldı.

## Manuel kabul

Mevcut başlatıcı önce 3000 ve 5080 portlarında Bilsoft süreçlerini tanır ve kapatır. Farklı bir uygulama çakışırsa PID’yi bildirir. Başlatılan ortam geçici PostgreSQL ve sentetik kimlik sağlayıcısı kullanır. Terminal 2’de Ctrl+C verileriyle birlikte bu oturumu kapatır. Hazır bir 06 oturumu açıksa mevcut oturumu kullanın. Terminal 2 komutu aynı portlarda yeni ve boş bir kabul ortamı açar.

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

**Terminal 3 · Hazırlığı doğrula ve Chrome’u aç**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
curl --fail --silent --show-error http://127.0.0.1:5080/health/ready
node src/web/node_modules/playwright/cli.js open --channel chrome --ignore-https-errors http://127.0.0.1:3000/panel/stok
```

Chrome komutu geçici kimlik sağlayıcısının kendinden imzalı HTTPS sertifikasını kabul eden ayrı bir oturum açar.

| Sentetik hesap | Şube ve 06’daki kullanım |
| --- | --- |
| **A · Stok görevlisi** | `demo`. Ürün kartı açar, tekil stok girişi yapar, barkod etiketi açar. |
| **A · Kasiyer** | `demo`. Kasayı açar ve nakit satış kaydeder. |
| **A · Şube yöneticisi** | `demo`. Asıl satış referansıyla tam iade yapar ve kasayı kapatır. |
| **A · Salt okuma** | `demo`. Stok ve kasayı okur. Satış ve iade kontrolleri gösterilmez. |
| **B · Makas yöneticisi** | `demo-b`. A şubesinin barkodu kendi şubesinde eşleşmez. |

| Kimlik | İşlem | Beklenen sonuç |
| --- | --- | --- |
| `M06-01` | [Stok](http://127.0.0.1:3000/panel/stok) ekranında stok görevlisiyle kart açın. SKU `DEMO-GMS-01`, ürün adı `Gümüş kolye ucu`, kategori `Kolye ucu`, milyem `925`, sabit fiyat `1250,00`. Stok girişinde fiziksel ve metal ağırlığın her birine `2,500` girin. | Kart stok **0**, giriş sonrası stok **1**. İlk geçerli girişte etiket `BK-D000001`, has gram **2,3125 g**. |
| `M06-02` | Kasiyerle [Kasa](http://127.0.0.1:3000/panel/kasa) ekranında `2000,00` TL ile kasa açın. [Hızlı Satış](http://127.0.0.1:3000/panel/satis) ekranında barkod kutusuna odaklanıp etiketi okutun veya kodu yazıp Enter’a basın. | Bugünün kasası **Açık**, **2.000,00 TL**. Ekranda ürün, barkod, **925 milyem**, **2,500 g**, **2,3125 g** ve nakit toplam **1.250,00 TL**. |
| `M06-03` | Chrome DevTools Network sekmesini açık tutup **Satışı onayla** seçin. Panelde çıkan **Satış referansı** değerini kopyalayın. Network’te `POST …/sales` isteğinin Payload alanındaki `requestId` değerini de alın. | HTTP **201**, stok **0**, kasa **3.250,00 TL** ve bir **Nakit satış** hareketi. |
| `M06-04` | Kasiyer oturumunda satış isteğini önce aynı `requestId`, ardından yeni `requestId` ile aşağıdaki Console komutlarından gönderin. Panelde barkodu tekrar arayın. | Tekrar **200** ve aynı satış referansı. Yeni anahtar **409 / piece_unavailable**. Barkod **Bu parça satılmış** gösterir. Stok **0**, kasa **3.250,00 TL**, bir hareket. |
| `M06-05` | Çıkın ve şube yöneticisiyle Hızlı Satış’a girin. **Asıl satış referansı** alanına M06-03’teki değeri yapıştırın, **Satışı bul** ve **Tam iadeyi onayla** seçin. Aynı iade isteğini aşağıdaki Console komutuyla tekrar gönderin. | İlk iade **201**. Sonraki istek **409 / already_refunded**. Stok **1**, kasa **2.000,00 TL**, biri tahsilat biri iade olmak üzere iki hareket. İki hareket aynı satış referansını taşır. |
| `M06-06` | Yöneticiyle Kasada sayılan nakde `2000,00` yazıp **Günü kapat** seçin. Hızlı Satış’a dönüp aynı barkodu yeniden okutun ve onaylayın. | Kapanış **2.000,00 TL**, fark **0,00 TL**. Satış **409 / cash_closed**. Stok **1**, kasa **Kapalı**, iki hareket. |
| `M06-07` | Yönetici olarak aşağıdaki Console sorgularıyla özgün satış ve kasa gününü tekrar okuyun. | Aynı özgün satış ve tek iade. İkisinde de **1.250,00 TL**. Kasa **2.000,00 TL**, iki hareket. Otomatik SQL kanıtında bir satış, bir satış satırı, bir iade, bir başlangıç stok girişi, bir stok çıkışı ve bir stok geri girişi. |

**M06-04 · Aynı ve yeni satış anahtarı**

Chrome Console’da `requestId` ve `barcode` alanlarına M06-03’teki değerleri girin.

```js
const saleUrl = "/api/panel/branches/1/sales";
const originalRequest = { requestId: "NETWORK_PAYLOAD_REQUEST_ID", barcode: "BK-D000001", expectedAmount: "1250.00" };
const postSaleTest = async (url, data) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return { http: response.status, body: await response.json() };
};
await postSaleTest(saleUrl, originalRequest);
await postSaleTest(saleUrl, { ...originalRequest, requestId: crypto.randomUUID() });
```

**M06-05 ve M06-07 · Çift iade ve son kayıtlar**

Yönetici oturumunda `saleReference` alanına ekrandan kopyaladığınız özgün satış referansını girin.

```js
const saleReference = "SATIS_REFERANSI";
const saleDetailsUrl = "/api/panel/branches/1/sales/" + saleReference;
const repeatRefund = await fetch(saleDetailsUrl + "/refund", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: "{}",
});
console.log(repeatRefund.status, await repeatRefund.json());
```

```js
const details = await (await fetch(saleDetailsUrl)).json();
const { day } = await (await fetch("/api/panel/branches/1/cash")).json();
console.log(details, day.expectedCash, day.countedCash, day.movements.map(({ kind, reference }) => ({ kind, reference })));
```

## Kabul durumu

**Kullanıcı manuel kabulü · Geçti.** Kullanıcı 4 Aralık 2026’da 07 talebinde 06 manuel kabulünü tamamladığını bildirdi. Beklenen sonuç M06 adımlarının kullanıcı tarafından kabul edilmesiydi. Kullanıcı bildirimi için komut, çıkış kodu ve süre uygulanamaz.

**4 Aralık 2026 · Standart portlarda Chrome ve PostgreSQL kabulü geçti.** Ürün kartı, açılış, satış, iade ve kapanış panelden çalıştırıldı. Tekrar istekleri aynı tarayıcı oturumundan gönderildi. SQL doğrulaması aynı geçici PostgreSQL kümesinde salt okunur çalıştı. Kabul verileri 3000/5080 üzerinde açık bırakıldı.

`M06-ACCEPT[1366x768]` gerçek çıkış kodu **0**, süre **5.141 sn**. Tam komut, ortam, commit ve değişiklik kümesi ortak kayıttadır. Chrome 158.0.8127.91, Playwright 1.65.1 ve PostgreSQL 18.6 kullanıldı. [Ortak koşu](<../../artifacts/panel-06/acceptance-attempt-1/logs/M06-ACCEPT[1366x768].log>) · [Son PostgreSQL özeti](../../artifacts/panel-06/acceptance-attempt-1/evidence/postgresql-final.json)

| Kimlik | Durum | Beklenen | Gözlenen | Adım süresi (sn) | Kanıt |
| --- | --- | --- | --- | ---: | --- |
| `M06-01` | Geçti | DEMO-GMS-01 kartı ve tekil giriş. Stok 0 → 1, barkod BK-D000001, has gram 2,3125 g. | DEMO-GMS-01 kartı ve tekil giriş HTTP 201. Stok 0 → 1, BK-D000001 ve 2,3125 g. | 0.660 | [Adım](<../../artifacts/panel-06/acceptance-attempt-1/evidence/M06-01.json>) |
| `M06-02` | Geçti | İstanbul iş günü açık, kasa 2.000,00 TL. Barkod klavyeden Enter'la okunur ve parça 1.250,00 TL gösterir. | 4 Aralık 2026 İstanbul iş günü açık. Kasa 2.000,00 TL. Klavye girdisi ve Enter, 925 milyem ve 1.250,00 TL teklifi gösterdi. | 0.549 | [Adım](<../../artifacts/panel-06/acceptance-attempt-1/evidence/M06-02.json>) |
| `M06-03` | Geçti | Satış 201, sunucu tutarı 1.250,00 TL, stok 0, kasa 3.250,00 TL ve bir tahsilat. | HTTP 201. 1.250,00 TL satış, stok 0, kasa 3.250,00 TL ve tek tahsilat. | 0.099 | [Adım](<../../artifacts/panel-06/acceptance-attempt-1/evidence/M06-03.json>) |
| `M06-04[same-key]` | Geçti | Aynı HTTP gövdesi 200 ve özgün satış referansı. Satış, stok ve kasa sayaçları aynı. | HTTP 200 ve özgün satış referansı. PostgreSQL sayaçları aynı. | 0.021 | [Adım](<../../artifacts/panel-06/acceptance-attempt-1/evidence/M06-04[same-key].json>) |
| `M06-04[new-key]` | Geçti | Yeni işlem anahtarlı aynı parça 409 piece_unavailable. Stok 0, kasa 3.250,00 TL. | HTTP 409 / piece_unavailable. Panel satılmış durumu ve stok 0 gösterdi. Kasa 3.250,00 TL, tek hareket. | 0.171 | [Adım](<../../artifacts/panel-06/acceptance-attempt-1/evidence/M06-04[new-key].json>) |
| `M06-05[full-refund]` | Geçti | Yönetici özgün satıştan 1.250,00 TL iade yapar. HTTP 201, stok 1, kasa 2.000,00 TL. | HTTP 201, özgün tutar 1.250,00 TL. Stok 1, kasa 2.000,00 TL ve iki hareket. | 0.492 | [Adım](<../../artifacts/panel-06/acceptance-attempt-1/evidence/M06-05[full-refund].json>) |
| `M06-05[duplicate-refund]` | Geçti | İkinci iade 409 already_refunded. Stok, satış, iade ve hareket sayaçları aynı. | HTTP 409 / already_refunded. PostgreSQL sayaçları aynı. | 0.015 | [Adım](<../../artifacts/panel-06/acceptance-attempt-1/evidence/M06-05[duplicate-refund].json>) |
| `M06-06[close]` | Geçti | Kapanış 200, sayılan ve beklenen 2.000,00 TL, fark 0,00 TL ve stok 1. | HTTP 200, kapalı. Sayılan ve beklenen 2.000,00 TL, fark 0,00 TL, stok 1. | 0.265 | [Adım](<../../artifacts/panel-06/acceptance-attempt-1/evidence/M06-06[close].json>) |
| `M06-06[closed-sale]` | Geçti | Kapalı kasada yeni satış 409 cash_closed. Stok 1, kasa 2.000,00 TL, iki hareket. | HTTP 409 / cash_closed. Stok 1, kasa 2.000,00 TL ve iki hareket. | 0.185 | [Adım](<../../artifacts/panel-06/acceptance-attempt-1/evidence/M06-06[closed-sale].json>) |
| `M06-07` | Geçti | Aynı özgün satış ve tek iade. İki tutar da 1.250,00 TL, stok 1, üç stok ve iki kasa hareketi. | Özgün satış ve iade 1.250,00 TL. Bir satış, bir satır, bir iade, üç stok ve iki kasa hareketi. | 0.021 | [Adım](<../../artifacts/panel-06/acceptance-attempt-1/evidence/M06-07.json>) |
| `S06-DEVICE[scanner]` | Bloke | Fiziksel okuyucuyla etiket okutulur. | Cihaza erişim yok. Chrome klavye girdisi ve Enter, M06-02’de geçti. | Uygulanamaz | Komut ve çıkış kodu uygulanamaz. |
