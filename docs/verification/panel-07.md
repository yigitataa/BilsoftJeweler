# 07 · Tedarikçi alımı ve cari hesaplar

06 manuel kabulü, 4 Aralık 2026 tarihli kullanıcı bildirimiyle **Geçti** olarak kaydedildi. Ürün kartı, tekil stok girişi, barkod araması, JWT/şube kapsamı ve işlem içi kasa yazımı 04–06’nın altyapısını kullanır. [01 rol matrisi](panel-03.md#01-ticari-rol-matrisi) · [04](panel-04.md) · [05](panel-05.md) · [06 kabul kaydı](panel-06.md#kabul-durumu)

## İşlevler

| İşlev ve kaynak | Girdi | Çıktı ve hata davranışı | Test |
| --- | --- | --- | --- |
| [Cari kart ve ekstre](../../src/api/Accounts/AccountEndpoints.cs) · [Panel](../../src/web/app/panel/cari/accounts.tsx) | Şube üyeliği. Yazımda UUID işlem anahtarı, müşteri veya tedarikçi türü ve ad. Ekstrede kart kimliği. | Kart oluşturma 201. Aynı yazım 200, aynı anahtarla farklı kart 409. Ekstre tarih, kaynak ve her satırda borç, alacak, birim ve o birimin yürüyen bakiyesini gösterir. Geçersiz girdi 400, oturumsuz 401, yetkisiz yazım 403, şube dışı kart 404. | `A07-AUTH`, `A07-DEMO`, `PANEL-ACCOUNTS[*]` |
| [Cari açılış](../../src/api/Accounts/AccountStore.cs) | Kart, işlem anahtarı, borç veya alacak, pozitif TL veya has gram. TL’de en fazla iki, has gramda altı ondalık hane. | İlk kayıt 201, aynı kayıt 200. Kart ve birim başına ikinci açılış 409. Hatalı birim/ölçek 400. Açılışın kaynağı kendi kayıt kimliğidir. | `A07-OPENING[TRY,FINE_GRAM]` |
| [Tekil tedarikçi alımı](../../src/api/Accounts/AccountStore.cs) · [Stok yazımı](../../src/api/Inventory/InventoryStore.cs) | İşlem anahtarı, şubenin tedarikçisi ve mevcut ürün kartı, fiziksel/metal gram, TL alış maliyeti ve alımdaki nakit. Nakit 0 ile maliyet arasında. | 201 ve alım kimliği, barkod, alış maliyeti, alınırken ödenen nakit. Parça, giriş hareketi, varsa nakit çıkışı ve borç tek işlemde kaydedilir. Satış fiyatı ürün kartında okunur. Aynı işlem 200, farklı girdiyle tekrar 409. Kasa gerekli ve açık değilse 409. PostgreSQL yazım hatası 503 ve tam geri alma. | `A07-DEMO`, `A07-PURCHASE[300,800]`, `A07-ROLLBACK[purchase-*]` |
| [Tedarikçi ödemesi ve müşteri tahsilatı](../../src/api/Accounts/AccountStore.cs) · [Kasa](../../src/api/Cash/CashStore.cs) | Kaynak alış veya satış kimliği, işlem anahtarı, açık borcu aşmayan pozitif TL. | 201 ve kaynağa bağlı kasa ile cari hareketi. Aynı istek 200. Değişen içerik, açık borcu aşan tutar veya açık kasa eksikliği 409. Kasa, ödeme/tahsilat ve cari hareketi tek işlemde yazılır. | `A07-DEMO`, `A07-RETRY[*]`, `A07-RACE[*]`, `A07-ROLLBACK[collection-entry]` |
| [Vadeli satış ve tam iade](../../src/api/Sales/SaleStore.cs) · [Hızlı Satış](../../src/web/app/panel/satis/quick-sale.tsx) | Satışta barkod, güncel TL fiyat onayı, işlem anahtarı, isteğe bağlı müşteri ve nakit. Nakit fiyatın altındaysa müşteri gerekir. İadede asıl satış referansı ve yönetici izni. Satış ve iade, bugünün açık İstanbul kasasını gerektirir. | Satış 201, stok çıkışı, varsa nakit girişi ve kalan cari borç. İade 201, stok dönüşü, kalan borca ters kayıt ve varsa fiilen tahsil edilen tutarda kasa çıkışı. Sıfır nakitte kasa hareketi oluşmaz. Hatalı tutar 400. Fiyat değişikliği, satılmış parça, kapalı kasa veya ikinci iade 409. PostgreSQL yazım hatası 503 ve tam geri alma. | `A07-DEMO`, `A07-REFUND[0,0]`, `A07-REFUND[500,250]`, `A07-ROLLBACK[sale-entry]`, `A07-ROLLBACK[refund-entry]`, `S06-DEMO` |
| [006 migration](../../db/migrations/006_accounts.sql) | Boş test veritabanında 001–006 veya 06 şemasına sahip veritabanında yalnız 006. | Şube kapsamlı dört cari tablo. 06 satış ve iadelerinin kasa günü, tutarı ve referansı korunur. Üç yeni yazım izni varsayılan kapalıdır. | `A07-MIGRATION[empty]`, `A07-MIGRATION[existing]` |

Cari bakiyesi pozitifse müşterinin şubeye veya şubenin tedarikçiye olan borcunu gösterir. Negatif bakiye ilgili kartın alacağını gösterir. Açılış bakiyeleri birim bazında bağımsızdır. 07’de alım, satış, ödeme, tahsilat ve iade TL kullanır. Has gram cari açılışı ve ekstre takibi doğrulama kapsamındadır. Altınla ödeme ve döviz işlemleri sonraki aşamalardadır.

[PostgreSQL/API testleri](../../tests/integration/postgres_accounts.py) · [Chrome testleri](../../tests/e2e/account_screens.mjs)

## Manuel kabul

Manuel fixture sentetik roller, fiyatlar ve geçici PostgreSQL kullanır. Başlatıcı 3000/5080 portlarındaki önceki Bilsoft oturumunu sahiplik denetimiyle kapatır. Yabancı dinleyici varsa portu ve PID’yi bildirir. Terminal 2’de Ctrl+C geçici ortamı kapatır.

**Terminal 1 · Derleme**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

**Terminal 2 · Manuel ortamı yeniden başlatma**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual
```

**Terminal 3 · Ayrı Chrome oturumu**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
node src/web/node_modules/playwright/cli.js open --channel chrome --ignore-https-errors http://127.0.0.1:3000/panel/cari
```

Chrome komutu geçici sağlayıcının yerel HTTPS sertifikasını kabul eder. [Cari Hesaplar](http://127.0.0.1:3000/panel/cari) · [Stok](http://127.0.0.1:3000/panel/stok) · [Kasa](http://127.0.0.1:3000/panel/kasa) · [Hızlı Satış](http://127.0.0.1:3000/panel/satis) · [API hazırlığı](http://127.0.0.1:5080/health/ready)

| Sentetik hesap | Şube ve 07 yetkisi |
| --- | --- |
| A · Şube yöneticisi | `demo`. Ürün kartı, cari kart ve açılış, tedarikçi alımı ve ödeme, müşteri tahsilatı, iade ve kasa. |
| A · Kasiyer | `demo`. Kasa açılışı, Hızlı Satış ve müşteri tahsilatı. |
| A · Stok görevlisi | `demo`. Ürün kartı ve fiziksel stok girişi. Tedarikçi alımı yönetici iznine bağlıdır. |
| A · Salt okuma | `demo`. Cari liste ve ekstreyi okur. |
| B · Makas yöneticisi | `demo-b`. Yalnızca kendi şubesine erişir. |

### Ana senaryo

Bakiyeler TL’dir. Stok sütunu satılabilir tekil parça adedidir.

| Kimlik | Adım | Stok | Kasa | Tedarikçi borcu | Müşteri borcu |
| --- | --- | ---: | ---: | ---: | ---: |
| `M07-01` | A · Şube yöneticisiyle `demo` şubesinde Kasa’yı **2.000,00** ile açın. Stok’ta `DEMO-GMS-01`, Gümüş kolye ucu, Kolye ucu, 925 milyem, sabit fiyat **1.250,00** kartını oluşturun. Cari Hesaplar’da **Sentetik Tedarikçi** ve **Sentetik Müşteri** oluşturun. | 0 | 2.000,00 | 0,00 | 0,00 |
| `M07-02` | Cari Hesaplar → Tekil parça alımı. Tedarikçiyi ve ürün kartını seçin. Fiziksel ve metal ağırlık **2,500 g**, maliyet **800,00**, alımda nakit **0,00**. Oluşan barkodu kopyalayın. Stok’ta parçanın has gramı **2,3125 g**. | 1 | 2.000,00 | 800,00 | 0,00 |
| `M07-03` | Tedarikçinin ekstresini açın. Açık alımı seçip **300,00** ödeyin. Ekstrede 800,00 borç ve 300,00 alacak aynı alım referansını taşır. | 1 | 1.700,00 | 500,00 | 0,00 |
| `M07-04` | A · Kasiyerle Hızlı Satış’a girin. Barkodu girip Enter’a basın, müşteriyi seçin ve **500,00** nakit alın. Satış referansını kopyalayın. | 0 | 2.200,00 | 500,00 | 750,00 |
| `M07-05` | Cari Hesaplar’da müşteriyi ve açık satışı seçin. **250,00** tahsil edin. 750,00 borç ve 250,00 alacak aynı satış referansına bağlıdır. | 0 | 2.450,00 | 500,00 | 500,00 |
| `M07-06` | A · Şube yöneticisiyle müşteri ekstresinde **Has gram**, **Borç**, **2,312500** açılışını kaydedin. Has gram bakiye **2,312500 g**. | 0 | 2.450,00 | 500,00 | 500,00 |

### Ayrı tam iade senaryosu

Aynı ortamda ana senaryonun satışını açık bırakın. A · Şube yöneticisiyle **İade Test Müşterisi** kartı oluşturun. Stok ekranında mevcut ürün kartına **2,500 g** fiziksel ve metal ağırlıklı yeni bir parça girin. Aşağıdaki müşteri borcu yalnız bu karta aittir. İlk müşterinin bakiyesi her adımda **500,00 TL** kalır.

| Kimlik | Adım | Stok | Kasa | Tedarikçi borcu | İade test müşterisi |
| --- | --- | ---: | ---: | ---: | ---: |
| `M07-07[setup]` | İkinci parçanın yeni barkodunu alın. | 1 | 2.450,00 | 500,00 | 0,00 |
| `M07-07[sale]` | İkinci parçayı İade Test Müşterisi’ne satın. Nakit **500,00**. Yeni satış referansını kopyalayın. | 0 | 2.950,00 | 500,00 | 750,00 |
| `M07-07[collection]` | İkinci satışa **250,00** tahsilat ekleyin. | 0 | 3.200,00 | 500,00 | 500,00 |
| `M07-07[refund]` | Yöneticiyle Hızlı Satış → Tam iade, yeni satış referansını girin. **750,00 TL nakit iade** ve **500,00 TL kapanacak borç** gösterilir. Onay nakit iadesini, ters cari hareketi ve stok dönüşünü kaydeder. Ekstrede 500,00 alacak türünde ters kayıt görünür. | 1 | 2.450,00 | 500,00 | 0,00 |

### Standart port kabul koşusu

**Kullanıcı manuel kabulü · Geçti.** Kullanıcı 4 Aralık 2026’da 08 talebinde 07 manuel kabulünün geçtiğini bildirdi. Kullanıcı bildirimi için komut, çıkış kodu ve süre uygulanamaz.

**4 Aralık 2026 · Kullanıcının isteğiyle kabul adımlarını mevcut sentetik panelde Chrome üzerinden çalıştırdım.** Ana satış ile ayrı iade senaryosu aynı PostgreSQL kümesinde doğrulandı. Sentetik kayıtlar 3000/5080 üzerinde incelemeye açık.

`M07-ACCEPT[1366x768]` **Geçti**, gerçek çıkış **0**, süre **10.228 sn**. Chrome 158.0.8127.108 ve Playwright 1.65.1. Tam komut, ortam, Git tabanı ve değişiklik kümesi ortak kayıtta. [Chrome koşusu](<../../artifacts/panel-07/standard-acceptance-attempt-1/logs/M07-ACCEPT[1366x768].log>)

Sayısal sütun sırası stok, kasa, tedarikçi borcu, ana müşteri borcu ve varsa iade müşterisi borcudur.

| Kimlik | Durum | Beklenen | Gözlenen | Süre (sn) | Kanıt |
| --- | --- | --- | --- | ---: | --- |
| `M07-ENV` | Geçti | Web 3000/API 5080 hazır. Sentetik demo şubesi boş. | Web ve API HTTP 200. demo şubesi, kart ve stok boş, açık kasa yok. | 0.552 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-ENV.json>) |
| `M07-01` | Geçti | Ürün ve cari kartları, stok 0, kasa 2000, borçlar 0/0. | 0 / 2000.00 / 0.00 / 0.00 | 0.532 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-01.json>) |
| `M07-02` | Geçti | Vadeli 800 TL alım. Stok 1, kasa 2000, borçlar 800/0, parça 2,3125 g. | 1 / 2000.00 / 800.00 / 0.00. Has gram 2.3125 g. Barkod `BK-D000001`. | 0.097 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-02.json>) |
| `M07-03` | Geçti | Ödeme 300. Stok 1, kasa 1700, borçlar 500/0. İki ekstre satırı alıma bağlı. | 1 / 1700.00 / 500.00 / 0.00 | 0.161 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-03.json>) |
| `M07-04` | Geçti | Kasiyerle 1250 TL satış, 500 nakit, 750 cari. Stok 0, kasa 2200, borçlar 500/750. | 0 / 2200.00 / 500.00 / 750.00 | 0.383 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-04.json>) |
| `M07-05` | Geçti | Kasiyerle 250 TL tahsilat. Stok 0, kasa 2450, borçlar 500/500. Ekstre kaynak satışı gösterir. | 0 / 2450.00 / 500.00 / 500.00 | 0.175 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-05.json>) |
| `M07-06` | Geçti | Has gram açılışı 2,312500 g. Stok 0, kasa 2450, TL borçlar 500/500. | 0 / 2450.00 / 500.00 / 500.00. Has gram 2.312500 g. | 0.437 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-06.json>) |
| `M07-07[setup]` | Geçti | İade için ayrı kart ve ikinci parça. Stok 1, kasa 2450, borçlar 500/500/0. | 1 / 2450.00 / 500.00 / 500.00 / 0.00 Barkod `BK-D000002`. | 0.208 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-07[setup].json>) |
| `M07-07[sale]` | Geçti | İkinci satışta 500 TL nakit. Stok 0, kasa 2950, borçlar 500/500/750. | 0 / 2950.00 / 500.00 / 500.00 / 750.00 | 0.400 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-07[sale].json>) |
| `M07-07[collection]` | Geçti | İkinci satıştan 250 TL tahsilat. Stok 0, kasa 3200, borçlar 500/500/500. | 0 / 3200.00 / 500.00 / 500.00 / 500.00 | 0.168 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-07[collection].json>) |
| `M07-07[refund]` | Geçti | 750 TL iade ve 500 TL cari ters kayıt. Stok 1, kasa 2450, borçlar 500/500/0. | 1 / 2450.00 / 500.00 / 500.00 / 0.00. İade 750.00 TL, kaynak satışa bağlı. | 0.512 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-07[refund].json>) |
| `M07-08[retry]` | Geçti | Ödeme/tahsilat tekrarı 200, çift iade 409. Hareket sayısı ve bakiyeler aynı. | 1 / 2450.00 / 500.00 / 500.00 / 0.00. Ödeme 200, tahsilat 200, çift iade 409. 6 kasa hareketi. | 0.296 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-08[retry].json>) |
| `M07-09[access]` | Geçti | Salt okuma ekstre 200, tahsilat 403. B hesabı A ekstresine 404 alır. | Salt okuma ekstresi 200, tahsilat 403, yabancı şube 404. | 0.525 | [Adım](<../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-09[access].json>) |

| Kimlik | Deneme | Durum | Beklenen ve gözlenen | Çıkış | Süre (sn) | Kanıt |
| --- | ---: | --- | --- | ---: | ---: | --- |
| `M07-POSTGRES` | 1 | Kaldı | Kontrol 7 cari hareket bekliyordu. Has gram açılışı dahil 8 geçerli hareket okundu. psql çıkışı 0, doğrulama çıkışı 1. | 1 | 0.206 | [Koşu](../../artifacts/panel-07/standard-acceptance-attempt-1/logs/M07-POSTGRES.log) |
| `M07-POSTGRES` | 2 | Geçti | 8 cari, 6 kasa, 5 stok hareketi. Stok 1, kasa 2.450,00 TL. Borçlar 500/500/0. Has gram 2,312500. İade satış, cari ve kasa kayıtlarına bağlı. | 0 | 0.180 | [Koşu](../../artifacts/panel-07/standard-acceptance-attempt-2/logs/M07-POSTGRES.log) · [SQL özeti](../../artifacts/panel-07/standard-acceptance-attempt-2/evidence/postgresql-final.json) |

[Ana müşteri ekstresi](../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-final.png) · [İade onayı](../../artifacts/panel-07/standard-acceptance-attempt-1/evidence/M07-07-iade-onayi.png)

## Otomatik doğrulama

[Her test kimliği, önceki denemeler, beklenen ve gözlenen sonuçlar](../../artifacts/panel-07/kosular.md). Loglarda tam komut, gerçek çıkış kodu, ortam, Git tabanı, değişiklik kümesi ve süre yer alır.

### Migration

`A07-MIGRATION[empty]` boş veritabanında 001–006 zincirini, `A07-MIGRATION[existing]` 06 şemasında mevcut satış, iade, kasa kapanışı, stok, fiyat ve yetkilerin korunmasını doğruladı. İki koşu da gerçek PostgreSQL 18.6 kullandı.

### Yetki, tekrar, eşzamanlılık ve geri alma

`A07-AUTH` oturumsuz, yetkisiz ve şube dışı isteklerde 401, 403 ve 404 yanıtlarını ve RLS’yi doğruladı. Aynı ödeme veya tahsilatın eşzamanlı iki çağrısı 201 ve 200 döndürdü. Farklı anahtarlı iki istek açık borcu aştığında yalnız biri yazıldı. Stok, kasa ve cari tetikleyicilerinin ürettiği ara hatalar HTTP 503 döndürdü. Önceki yazımlar işlem içinde gözlendi ve tüm kalıcı sayaçlar korundu.

### Port yönetimi

`A07-PORT[foreign]` sentetik bir yabancı dinleyicinin PID’sini raporladı ve dinleyici ardından yeni bir bağlantı kabul etti. `A07-PORT[3000,5080]` eski Bilsoft başlatıcısının kapanışı, yeni 3000/5080 dinleyicilerinin sahipliği, panel ve sağlık uçlarının HTTP 200 yanıtı ile oturumsuz özel uçların HTTP 401 yanıtını denetledi.

### Önceki denemeler

İlk S06-DEMO denemesinde sandbox, PostgreSQL paylaşımlı belleğini engelledi. Geçici yerel küme erişimiyle ayrı deneme geçti. İlk Chrome koşularında kanıt okuması HTTP 201 yanıtının gövdesini kaybetti. Tekrar koşusu cari kart türü seçicisinin etiketini açığa çıkardı. Seçiciler açık etiketlerle bağlandı. Fiyatlar regresyonunda yakalanan fazladan cari liste isteği barkodla satılabilir parça bulunduğunda çalışacak şekilde taşındı. [Denemeler ve tekrar kayıtları](../../artifacts/panel-07/kosular.md)

### Son regresyon koşusu

**114 adım Geçti.** Stok, kasa, mevcut nakit satış ve iade, oturum, şube kapsamı ve kamu fiyat regresyonları dahil. Gerçek süreç çıkışı **0**, süre **318,958 sn**. macOS 15.8.3 arm64, .NET 10.0.404, Node.js 22.23.2, npm 10.9.8, PostgreSQL 18.6, Chrome 158.0.8127.91 ve Playwright 1.65.1. Git tabanı `bc8535360e970868a1115e34c2f52e916b90f8ea`. [Ortak koşu](../../artifacts/panel-07/full-attempt-2.log) · [Kaynak manifestosu](../../artifacts/panel-07/full-attempt-2/inputs.sha256) · [Adım dizini](../../artifacts/panel-07/full-attempt-2/index.json)

```sh
env PLAYWRIGHT_CHANNEL=chrome DOTNET_CLI_HOME=/tmp/bilsoft-07-cli NuGetAudit=false npm_config_offline=true npm_config_audit=false python3 -B tests/verify.py --output artifacts/panel-07/full-attempt-2
```

Tam koşudan sonra Hızlı Satış’ın açıklama metni nakit ve cari tutarı kapsayacak şekilde güncellendi. Son web derlemesi, iki ekran boyutunda cari ve peşin satış akışları ve manuel panelin yeniden başlatılması **Geçti**. [Teslim koşusu](../../artifacts/panel-07/delivery-ui-attempt-1/index.json) · [Manuel başlatıcı](../../artifacts/panel-07/delivery-ui-attempt-1/launcher.log)

Kabul koşusu sırasında 07 PostgreSQL/API kümesindeki 18 senaryo ve 06 peşin satış/iade regresyonu ayrıca tekrar çalıştırıldı. **19 adım Geçti.** [Tekrar koşusu](../../artifacts/panel-07/acceptance-regression-attempt-1/index.json)
