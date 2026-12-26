# Bilsoft Kuyumculuk

Yerel iskelet ASP.NET Core 10 API'yi ve Next.js App Router ile TypeScript web uygulamasını içerir. Mimari kararlar [docs/adr](docs/adr) altında, doğrulama kayıtları [docs/verification](docs/verification) altındadır.

[Kod atlasını](docs/kod-atlasi/index.html) yerel tarayıcıda açarak dosyaları, satır açıklamalarını ve HTTP uçlarını arayabilirsin. [Özellik ve teknoloji rehberi](docs/kod-atlasi/ozellikler.md) işlem akışlarını ve SignalR dahil alternatifleri karşılaştırır. [İlk fiyat akışının eski rehberi](docs/kod-rehberi.md) önceki tasarımı anlatır.

## Ana veritabanıyla paneli açma

Bu bilgisayarda proje kökünde `./baslat` çalıştır. Komut yerel PostgreSQL kümesini gerekirse başlatır ve `bilsoft_export_20261210` veritabanıyla [paneli](http://127.0.0.1:3000/panel) açar. Panel zaten açıksa bağlantıyı denetleyip adresi yazdırır. Paneli başlatan terminalde Ctrl+C web ve API süreçlerini kapatır. PostgreSQL çalışmaya devam eder.

Terminali kapattıysan yeni bir terminalde proje klasörüne geçip `./durdur` çalıştır. Komut 3000 ve 5080 portlarını kontrol eder. İkisi de boşsa başarıyla çıkar. Bir portu kullanan uygulamanın bu projeye ait olduğunu doğrulayamazsa hata verir.

**Yeniden başlatmak** için `./durdur && ./baslat` çalıştır. Açık panelde `./baslat` yalnızca bağlantıyı kontrol eder. Kapalıyken son derlemeyi açar.

**Kaynak kodu güncellediğinde** proje kökünde aşağıdaki adımları uygula. Yalnızca API değiştiyse npm satırını, yalnızca web değiştiyse dotnet satırını atlayabilirsin. Bağımlılıklar değiştiyse ilgili derlemeden önce web için `npm --prefix src/web ci` çalıştır. .NET derlemesi paketleri otomatik geri yükler. Veritabanı değişiklikleri için ilgili sürümün geçiş adımlarını uygula.

```sh
./durdur &&
  dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release &&
  npm --prefix src/web run build &&
  ./baslat
```

## Gereksinimler

- Git ve bir POSIX kabuğu
- .NET SDK **10.0.404** (`global.json`)
- Node.js **22.23.2** (`.nvmrc`) ve npm **10.9.8** (`src/web/package.json`)
- İlk web kurulumu için npm kayıt defterine erişim veya gereken paketleri içeren bir npm önbelleği

Kalıcı fiyat akışı için PostgreSQL ve `psql` gerekir. İlk .NET kurulumu Npgsql paketine erişir.

## Yerel ve CI doğrulaması

Temiz bir proje kopyasında proje kökünden aşağıdaki komutu çalıştır. Python 3.9+, PostgreSQL 18
(`initdb`, `pg_ctl`, `psql` PATH üzerinde) ve yukarıdaki sabit .NET, Node.js ve npm sürümleri gerekir.
PostgreSQL senaryoları geçici Unix soketleri ve sentetik şube/kur verileri kullanır.

```sh
python3 -B tests/verify.py --output artifacts/ci/normal
```

Ortak koşucu sırasıyla kilitli .NET ve npm kurulumlarını, boş veritabanı migration ve fixture kontrolünü,
Release API ve test derlemeleri ile web üretim derlemesini, HTTP duman testlerini, .NET birim testlerini,
demo API ve PostgreSQL API/DB entegrasyonlarını ve Playwright'ı çalıştırır. GitHub Actions aynı komuta
`--browser-dependencies` ekleyerek Linux Chromium sistem paketlerini kurar. Kurulu Google Chrome için
yerelde `PLAYWRIGHT_CHANNEL=chrome` kullan. İkinci temiz kopyada aynı komutu çalıştır ve test kimliklerini
[katalog eşlemesi](docs/verification/catalog.md) ile karşılaştır. Her deneme için yeni bir `--output` dizini seç.

`--output` altında .NET TRX dosyaları `dotnet/`, Playwright JSON sonuçları `playwright/`, ekran görüntüleri
ve tarayıcı hata izleri `browser/` dizinine yazılır. `index.json` komutları, gerçek süreç çıkış kodlarını,
hazırlık eksikleri yüzünden çalışmayan adımları ve log bağlantılarını içerir. Bir test hatası CI işini
başarısız yapar. GitHub Actions oluşan dosyaları `verification-<run_attempt>` adıyla yükler.

S-03'ün hatalı koşusunu GitHub Actions'ta `Verification` iş akışını `failure_probe=true` ile başlatarak
doğrula. Normal adım geçtikten sonra iki kontrollü assertion başarısız olur. İş sonucunun `failure`
olduğunu ve aynı koşunun özetinden `verification-<run_attempt>-failure` arşivinin indirildiğini doğrula.
Arşivin `failure/` dizininde .NET `Failed` TRX sonucu, Playwright `Kaldı` JSON sonucu ve tarayıcı trace'i
bulunmalıdır. Aynı hata adımını mevcut Release derlemeleriyle yerelde çalıştırabilirsin. Beklenen çıkış 1'dir.

```sh
python3 -B tests/verify.py --output artifacts/ci/failure --failure-probe
```

## Kurulum ve derleme

Proje kökünden çalıştır.

```sh
git rev-parse --show-toplevel
dotnet --version
node --version
npm --version
cp .env.example .env
dotnet restore src/api/Bilsoft.Kuyumculuk.Api.csproj --locked-mode
dotnet build src/api/Bilsoft.Kuyumculuk.Api.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

## Çalıştırma

Birinci terminalde proje kökünden API'yi başlat. Port denetimi mevcut Bilsoft sürecini doğrulayıp kapatır. Başka bir uygulama portu tutuyorsa komut çakışmayı bildirir.

```sh
set -a
. ./.env
set +a
python3 -B scripts/local_ports.py 5080 && ASPNETCORE_URLS=http://127.0.0.1:5080 dotnet run --project src/api/Bilsoft.Kuyumculuk.Api.csproj -c Release --no-build --no-launch-profile
```

İkinci terminalde derlenmiş web uygulamasını başlat.

```sh
python3 -B scripts/local_ports.py 3000 && PRICING_API_URL=http://127.0.0.1:5080 PANEL_ORIGIN=http://127.0.0.1:3000 npm --prefix src/web run start -- --hostname 127.0.0.1 --port 3000
```

- API canlılık adresi `http://127.0.0.1:5080/health/live` bir `GET` isteğine HTTP 200 ve `{"status":"ok"}` döner. Bu kontrol yalnızca API sürecini ölçer.
- `GET /health/ready` PostgreSQL bağlantısı, fiyat şeması ve uygulama izinleri hazırsa HTTP 200, diğer durumlarda HTTP 503 döner.
- İlk sayfa `http://127.0.0.1:3000/` adresinde açılır.

## Ürün kartı, stok ve etiket

`/panel/stok` seçili şubenin ürün kartlarını ve tekil fiziksel parçalarını gösterir. `catalog.write` izni ürün kartı açma ve etiketi görüntüleme/yazdırma, `stock.receive` izni tekil parça girişi içindir. İzinler `pricing.branch_membership` kaydındaki `can_write_catalog` ve `can_receive_stock` alanlarından verilir. Şube üyeliği tüm okumalar için gereklidir. `003_inventory.sql` mevcut 001–002 kurulumuna sırasıyla uygulanır.

Ürün kartında SKU, ad, kategori, milyem ve sabit TL satış fiyatı tutulur. Stokta fiziksel ağırlık, metal ağırlığı ve PostgreSQL'de hesaplanan has gram ayrı görünür. Barkod arama formu yazılan veya klavye okuyucusundan gelen kodu Enter ile gönderir. Etiket tek sayfalık 50 × 25 mm şablon kullanır. Baskıda %100 ölçek ve başlık/altbilgi kapalı olmalıdır. [04 manuel kabul ve örnek girdiler](docs/verification/panel-04.md#manuel-kabul)

## TL kasa

Aynı İstanbul iş gününde **Kasa → Kasayı yeniden aç** ile son sayım bakiyesinden devam edilebilir. İşlem hem kasa açma hem kapatma yetkisi ister. Önceki sayım **Önceki kapanışlar** tablosunda saklanır. Mevcut kurulumlarda `011_cash_reopening.sql` uygulanır. [Yeniden açılış ve doğrulama](docs/verification/cash-reopening.md)

`/panel/kasa` şubenin Europe/Istanbul iş günü için açılış bakiyesini, hareketlerini, fiziksel nakit ve ayrı kart/POS toplamını gösterir. Açık kalan önceki iş günü ekranda tarihini korur ve önce kapatılır. Kapanış için sayılan nakit beklenen tutara eşit olmalıdır.

Mevcut kurulumda envanterden sonra `004_cash_register.sql` uygulanır. API, üyelikteki `can_open_cash`, `can_write_cash_movement` ve `can_close_cash` izinlerini kullanır. [05 manuel kabul ve örnek değerler](docs/verification/panel-05.md#manuel-kabul)

## Barkodla nakit satış ve tam iade

`/panel/satis` seçili şubede tek fiziksel parçayı barkodla bulur. Ürün kartının sabit TL fiyatı onaylanınca sunucu tutarı satış satırına kaydeder. `sales.create` izni ve bugünün İstanbul iş gününe ait açık kasa gerekir. Satışın referansı stok çıkışı ve nakit tahsilatıyla bağlantılıdır.

`sales.return` izni olan yönetici asıl satış referansıyla parçanın tam iadesini kaydeder. Parça yeniden satılabilir. Peşin satışın orijinal tutarı bugünün açık kasasından düşer. Mevcut kurulumda `004_cash_register.sql` sonrasında `005_sales.sql` uygulanır. [06 manuel kabul](docs/verification/panel-06.md#manuel-kabul)

### Cari hesaplar ve tedarikçi alımı

`/panel/cari` müşteri ve tedarikçi kartlarını, açılış kayıtlarını, TL ve has gram bakiyelerini ve kaynak referanslı ekstreyi gösterir. Tedarikçi alımı mevcut ürün kartından bir barkodlu parça üretir ve alış maliyetini alım kaydına yazar. Alım ödemesi ve müşteri tahsilatı kaynak alım veya satış üzerinden yapılır.

Hızlı Satış’ta müşteri seçip nakit tutarını sıfır girerek tam veresiye, daha yüksek bir tutar girerek kısmi nakit satış yapılabilir. Tam iade fiilen tahsil edilen nakdi kasadan düşer, açık borcu ters kayıtla kapatır ve parçayı stoka döndürür. `006_accounts.sql` mevcut 06 kasa bağlantılarını korur. Yeni cari, alım ve tahsilat izinlerinin varsayılanı kapalıdır. [07 manuel kabul ve doğrulama](docs/verification/panel-07.md#manuel-kabul)

### Hurda altın, takas ve altın kasası

`/panel/altin` müşteri hurda alımını, barkodlu takası, fiziksel hurda partilerini ve has gram kasa hareketlerini gösterir. Ürün ve hurda bedeli arasındaki TL farkı yönüne göre kasaya, pozitif fark seçimle satışın carisine yazılır. Yetkili iade, asıl takas üzerinden ürünü stoka döndürür ve eldeki hurda partisini müşteriye çıkarır.

`006_accounts.sql` sonrasında `007_gold_trade.sql` uygulanır. Hurda alımı ve takas, şubenin Fiyatlar ekranındaki güncel Has Gram Altın alış kurunu kullanır. Kur bayatsa yeni işlem için güncel kur veya süreli manuel alış fiyatı gerekir. İşlemde kullanılan fiyat ve müşteriyle anlaşılan bedel ayrı saklanır. Sentetik manuel ortam referans olarak **800,00 TL / has g** kullanır. [08 manuel kabul ve doğrulama](docs/verification/panel-08.md#manuel-kabul)



### Döviz, karma ödeme, taksit ve has gram kapama

`/panel/odemeler` şubenin USD/EUR kasasını ve banka/POS kural sürümlerini gösterir. Hızlı Satış’ta **Karma ödeme / taksit** seçeneği güncel şube kurlarıyla ödeme bileşenlerini hesaplar. Cari Hesaplar’daki **Has gram borcu kapama** TL kasasından veya seçilen altın partisinden ödeme kaydeder. Mevcut kurulumda 012 sonrasında `013_commerce_payments.sql` uygulanır. [10 doğrulama ve manuel kabul](docs/verification/panel-10.md)

### Yazdırılabilir fişler ve e-belge testi

Satış detayındaki satış fişi ve Cari Hesaplar’daki tahsilat/ödeme fişleri, kaydedilmiş işlem tutarlarıyla hazırlanır. **Belge Ayarları** şubeye göre fiş görünümünü ve belge düzenleyen tarafı kaydeder. **Satış detayı → e-Fatura / e-Arşiv** akışı yerel sentetik sağlayıcıyla çalışır. **Cari Hesaplar → Alış belgeleri → Gelen e-belge** teslim alınmış alışa test belgesi bağlar. Mevcut 013 şemasına `014_trade_documents.sql` uygulanır. [11 doğrulama ve manuel kabul](docs/verification/panel-11.md)

Kasa kapanışında sayım farkı varsa onay penceresi açılır. **Vazgeç** kasayı açık bırakır. **Farkı onayla ve kapat** beklenen ve sayılan tutarları ayrı kaydeder. [Kasa farkı onayı](docs/verification/cash-count-confirmation.md)

### Yönetici özeti ve işlem raporları

Mağaza Özeti’ndeki tutarlar, aynı şube ve İstanbul iş günü ile ilgili raporu açar. **Raporlar** menüsünden Satış ve İade, Tedarikçi Alımı, Stok ve Hareket, Kasa ve Ödeme ve Cari Ekstre için günlük, aylık, yıllık veya özel dönem seçilebilir. Mevcut 015 şemasına `016_stock_movement_reporting.sql` uygulanır. [12 doğrulama ve manuel kabul](docs/verification/panel-12.md)

### Emanet, tamir, atölye ve özel sipariş

**Emanet ve Atölye** panelinde müşteri emanetleri, tamir teslim zinciri, 08 hurda partilerinin dönüşümü ve kaporalı özel siparişler bulunur. Mevcut 016 şemasına `017_workshop.sql` uygulanır. [13 doğrulama ve manuel kabul](docs/verification/panel-13.md)

### Stok sayımı, şube transferi ve açılış aktarımı

**Stok İşlemleri** panelinde barkodla sayım ve fark onayı, aynı işletmenin şubeleri arasında transfer ve CSV açılış aktarımı bulunur. Mevcut 017 şemasına `018_stock_operations.sql` uygulanır. [14 doğrulama ve manuel kabul](docs/verification/panel-14.md)

### Pilot prova

`python3 -B tests/pilot/rehearse.py --output artifacts/panel-15/rehearsal` izole PostgreSQL, Kestrel, Next.js ve Chrome ile çoklu terminal, yedek/geri yükleme ve migration geri dönüş provası yapar. `python3 -B tests/e2e/panel_fixture.py --manual --pilot` temiz sentetik kabul ortamını standart portlarda açar. [15 işletim ve kabul kılavuzu](docs/verification/panel-15.md)

Tasarım ve rapor kabulü için `python3 -B tests/e2e/panel_fixture.py --retail-demo` standart portlarda iki şubeli, 119 günlük dolu test mağazasını açar. [Kuyumcu demo verisi ve manuel senaryolar](docs/verification/retail-demo.md)

## TV ve vitrin

`/tv` ve `/vitrin` varsayılan olarak `demo` şubesini gösterir. Başka bir şube için `/tv/<slug>` veya `/vitrin/<slug>` kullan. Web sunucusu aynı kamu REST adresini API'ye iletir. API farklı bir adreste çalışıyorsa web sürecini başlatırken `PRICING_API_URL` değerini ayarla. Varsayılan değer `http://127.0.0.1:5080`'dir.

Fiyatlar panelinde, TV ve vitrinde otomatik fiyatın kaynak zamanı 90 saniyeyi doldurduğunda işlem geçerliliği biter. Satış ve ödeme yalnız güncel kur kullanır. Aynı eski gözlemi tekrarlayan sağlayıcı için `WAITING`, neden doğrulanamadığında `CHECKING` gösterilir. API, şube ve sembol başına son geçerli sağlayıcı yanıtını süreç belleğinde tutar. Son yanıtın üzerinden çekim aralığı artı 15 saniye geçtiğinde veya süreç yeniden başladığında yeni kanıt gelene kadar `CHECKING` kullanılır. Güncel bir gözlem alındığı halde süresi dolmuş yayın 5 saniye içinde yenilenmezse `STALE` görünür. SignalR daha yeni bir şube sürümü bildirdiğinde ekran 5 saniye içinde o sürüme ulaşamazsa fiyat akışında ayrıca `STALE` gösterilir.

TV ve vitrin açılışta fiyatları REST ile okur. SignalR üzerinden kendi şubelerine abone olur ve abonelik tamamlanınca REST ile tekrar eşitlenirler. Fiyat değiştiğinde sunucu güncel kamu fiyatlarını iletir. Ekranlar bağlantı sağlıklıyken 30 saniyede bir, kesintide 5 saniyede bir REST kontrolü yapar. Otomatik fiyat süresi dolunca `STALE` olur. Manuel fiyatın süresi dolunca tutar kaldırılır ve otomatik fiyat tekrar okunur. Geçerli yayın yoksa `UNAVAILABLE` görünür. Yönetim, satış ve ödeme işlemleri REST üzerinden devam eder.

Yerel kullanımda WebSocket doğrudan API'ye bağlanır. Farklı bir cihazdan erişimde `/hubs/prices` yolunu WebSocket yükseltmesiyle API'ye yönlendir veya web sürecinde tarayıcıdan ulaşılabilen `PRICE_HUB_URL` adresini ayarla. HTTPS ekranlarda güvenli bağlantı kullan. Yalnız REST için web sürecinde `PRICE_HUB_URL=off`, API ve fiyat yazan süreçlerde `PriceStream__Enabled=false` ayarla. Şema geçişi gerekmiyor. [Mimari, ölçümler ve doğrulama kayıtları](docs/verification/signalr/README.md)

## Panel oturumu ve makas

`/panel/fiyatlar` girişten sonra doğrulanmış şube üyeliklerini, seçili şubenin kur kalemlerini, kaynaklarını, alış ve satış fiyatlarını, güncelliğini ve has gram satış kuralını gösterir. İlk açılışta slug sırasındaki ilk üye şube seçilir. Salt okuma üyeleri makas kuralını görebilir. Yönetme izni olan üyeler yüzde olarak girdikleri makası, gördükleri kural sürümüyle kaydeder. Aynı anda yapılan değişiklikte panel taslağı saklar, güncel kuralı yükletir ve yeniden onay ister.

Gerçek giriş için sağlayıcıda `<PANEL_ORIGIN>/api/panel/callback` adresini Authorization Code ve S256 PKCE kullanan OIDC istemcisine kaydet. Web sürecinde HTTPS `PANEL_ORIGIN`, keşif belgesindeki tam `PANEL_OIDC_ISSUER`, `PANEL_OIDC_CLIENT_ID` ve API erişim belirtecini alacak `PANEL_OIDC_SCOPE` değerlerini ayarla. Sağlayıcı RFC 8707 kaynak göstergesi kullanıyorsa `PANEL_OIDC_RESOURCE` değerini ekle. Gizli istemci kullanılıyorsa `PANEL_OIDC_CLIENT_SECRET` sunucu ortamında `client_secret_basic` için kullanılır. Yerel HTTP origin yalnızca loopback adreslerinde kullanılabilir.

API sürecindeki `Authentication__Authority` ve `Authentication__Audience` sağlayıcının JWT erişim belirtecini doğrular. `GET /api/v1/admin/branches` doğrulanmış `sub` değerinden `id`, `slug` ve `canManagePriceRule` listesi döndürür. Üyeliği olmayan hesabın listesi boştur. Her özel kural okuması ve yazımı üyeliği PostgreSQL'den yeniden denetler. Panel çıkışı tarayıcının oturum çerezini siler. Süresi dolan oturum, görülen panel yoluna geri dönen yeni bir sağlayıcı girişi ister.

Sentetik hesaplarla [03 manuel kabul adımları](docs/verification/panel-03.md#manuel-kabul) ve [01 ticari izin referansı](docs/verification/panel-03.md#01-ticari-rol-matrisi) kayıtlıdır.

Release API, test hostu ve Next.js üretim derlemeleri hazırken `python3 -B tests/e2e/panel_fixture.py --demo-login` yerel kabul ortamını web için `127.0.0.1:3000`, API için `127.0.0.1:5080` üzerinde açar. Portlardan biri doluysa komut çakışmayı bildirir. Yalnızca yerel demoda geçerli olan `yonetici@bilsoft.example` ve `demo123` bilgilerini panelin ilk ekranına girip **Giriş yap** seçeneğini kullan. Sunucu demo bilgilerini loopback sağlayıcısında OIDC akışıyla doğrular. Yönetici rolü geçici PostgreSQL veritabanındaki atamadan okunur. Ctrl+C ortamı kapatır.

## İşletme Yöneticisi

İşletme Yöneticisi tek atanabilir roldür. Doğrulanmış OIDC kimliği ve veritabanındaki rol atamasıyla çözülür. Yönetici kendi işletmesinin tüm şubelerinde fiyat, stok, satış, iade, kasa, cari, hurda ve takas işlemlerini açabilir. Önceki hesapların kayıtlı şube izinleri korunur. Kullanıcılar ekranında mevcut bir hesaba İşletme Yöneticisi rolü atanabilir. Erişim kaldırma işlemi son etkin yöneticiyi korur.

İşletme başına ilk yönetici, şema sahibi tarafından doğrulanmış sağlayıcı `sub` değeriyle açıkça atanır.

```sh
psql -X -U bilsoft_migration -d bilsoft_pricing -v business_id='<işletme UUID>' -v subject='<doğrulanmış OIDC sub>' -f db/bootstrap_business_admin.sql
```

[Rol sözleşmesi ve manuel kullanım](docs/verification/tek-yonetici.md)

### Tek yöneticiyle mağaza günü

`/panel`, seçili şubenin İstanbul iş günündeki tedarikçi alımlarını, satışlarını, tam iadelerini, satılabilir stoğunu ve kasa durumunu gösterir. Son işlemlerde ilgili ekstre, satış, kasa hareketi ve parça bağlantıları bulunur. Temiz sentetik kabul ortamı `--manual --store-day` ile normal Chrome’da açılır. [09B kurulum ve kabul adımları](docs/verification/panel-09b.md)

**Dolu örnek panel.** Depo kökünde `python3 -B tests/e2e/panel_fixture.py --samples` çalıştırın. Ana portlar web için 3000 ve API için 5080’dir. Çalışan bir panel bu portları kullanıyorsa komut durur ve çakışmayı bildirir. Boş portlarda tek geçici veritabanıyla başlar ve `demo` şubesine beşer ürün, stok parçası, tedarikçi, müşteri, alım, satış ve iade ekler. Kasa kapanışı 2.000,00 TL, kasa hareketi sayısı 10’dur. Normal Chrome’da **Giriş yap → İşletme Yöneticisi** seçin. Ctrl+C geçici oturumu kapatır. [Ana panel](http://127.0.0.1:3000/panel)

**Çok parçalı işlemler.** Cari Hesaplar’daki alış belgelerinde parçalar taslak, onay ve teslim adımlarından geçer. Hızlı Satış’ta okutulan barkodlar sepete eklenir. Satış ve tam iade her parçanın stok hareketini ve tek nakit hareketini birlikte kaydeder. [09C manuel kabulü ve doğrulama](docs/verification/panel-09c.md)

## Trunçgil canlı kur bağlantısı

[Trunçgil Finans](https://finans.truncgil.com/today.json) has gram altın, çeyrek, yarım ve tam altın, gram gümüş, USD ve EUR alış/satış verilerini sağlar; API anahtarı gerekmez. Çeyrek, yarım ve tam altının doğrudan alış/satış fiyatları için mevcut fiyat veritabanına `019_truncgil_jewellery_quotes.sql` geçişini uygulayın. `GoldApi__BusinessId` ve `GoldApi__BranchId` yayınlanacak şubeyi belirler. `ConnectionStrings__Pricing` bu şubenin yer aldığı PostgreSQL'e `bilsoft_app` rolüyle bağlanmalıdır. Yapılandırmayı yükledikten sonra API'yi yeniden başlatın.

Tek istek tüm kurları getirir; varsayılan sorgulama aralığı 45 saniyedir. `GoldApi__MaxRequestsPerRun=0` istek sınırını kaldırır, `GoldApi__EnableAdditionalPairs=false` yalnız altını işler. Kaynak zamanı İstanbul saati olarak yorumlanır ve eski veriler yeniymiş gibi sunulmaz.

`GET /api/v1/public/stores/{slug}/prices` mevcut otomatik has gram satış yayınını döndürür. Çok kalemli `GET /api/v2/public/stores/{slug}/prices` sözleşmesi `/tv` ve `/vitrin` ekranlarına seçili şubenin alış ve satış yönlerini taşır. Panel, şube yetkisiyle manuel fiyat süresi ve kamu kalemi seçimini kaydeder. Ziynet katsayıları, kural onayı ve yönlerin kaynağı [ADR-06](docs/adr/0006-cok-kalemli-kur.md) ve [09 doğrulama ve kabul adımlarında](docs/verification/panel-09.md) kayıtlıdır.

## PostgreSQL fiyat akışı

PostgreSQL yöneticisiyle, proje kökünden rolleri bir kez oluştur. Örnekteki `bilsoft_pricing` boş ve bu uygulamaya ayrılmış bir veritabanıdır. Yerel PostgreSQL kimlik doğrulama ayarların gerektiriyorsa bağlantı seçeneklerini ve rol kimlik bilgilerini kendi ortamından ver.

```sh
psql -X -d postgres -f db/roles.sql
createdb --owner=bilsoft_migration bilsoft_pricing
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/001_pricing.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/002_branch_authorization.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/003_inventory.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/004_cash_register.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/005_sales.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/006_accounts.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/007_gold_trade.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/008_market_prices.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/009_user_access.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/010_single_business_admin.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/011_cash_reopening.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/012_purchase_documents_and_sale_baskets.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/013_commerce_payments.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/014_trade_documents.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/015_cash_count_confirmation.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/016_stock_movement_reporting.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/017_workshop.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/018_stock_operations.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/019_truncgil_jewellery_quotes.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/020_tv_products.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/fixtures/001_synthetic_branches.sql
```

Son komut iki yapay işletme, `demo` ve `demo-b` şubeleri ve şube başına bir başlangıç kuralı yükler. API ve operatör komutları `ConnectionStrings__Pricing` ortam değişkeninden `bilsoft_app` bağlantısını alır. Npgsql bağlantı seçeneklerinden `Host`, `Database` ve `Username=bilsoft_app` değerlerini ayarla. Gerekiyorsa şifreyi ortamın gizli bilgi deposundan sağla. Şemanın sahibi migration rolüdür. Özel fiyat satırlarında şube kapsamı transaction sonunda temizlenir.

API çalışırken ayrı bir terminalde, aynı bağlantı ayarıyla yapay has gram kurunu teslim et.

```sh
dotnet src/api/bin/Release/net10.0/Bilsoft.Kuyumculuk.Api.dll pricing rate a0000000-0000-4000-8000-000000000001 1 5000 "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
curl -fsS http://127.0.0.1:5080/api/v1/public/stores/demo/prices
```

`rate` işletme UUID’si, şube kimliği, pozitif ham tutar ve ISO-8601 gözlem zamanı alır. Geçerli bir teslim yeni snapshot ve güncel yayın yazar. Yinelenen, daha eski veya gelecekteki gözlem ve hesaplanamayan tutar reddedilir. Kamu fiyat adresi bilinen şube için 200 döner. Kur oluşmadan durum `UNAVAILABLE`, kaynak zamanı 90 saniyeye ulaşınca `STALE` olur. Bilinmeyen slug 404, DB erişim hatası 503 döner.

## Şube fiyat kuralı yönetimi

Yönetim API'si için `Authentication__Authority` değerine HTTPS kimlik sağlayıcısının adresini, `Authentication__Audience` değerine bu API'nin erişim belirteci hedef kitlesini ver. Her iki ayar da yönetim oturumu için gereklidir. Sağlayıcının doğrulanmış `sub` değeri `pricing.branch_membership.subject` ile eşleşir. Üyelikleri veritabanı sahibi rolü yönetir. Şube üyeliği özel okumaya izin verir ve `can_manage_price_rule = true` yazım yetkisi verir. Üyelikler yapılandırılan sağlayıcıya aittir. Sağlayıcı değişirse üyelikleri yeni sağlayıcının kimlikleriyle eşleştir.

`GET /api/v1/admin/branches/{branchId}/price-rule` geçerli `ruleVersion` ve `spread` değerlerini döndürür. `PUT` aynı adreste pozitif `expectedVersion` ve ondalık `spread` alır. Örnekte `BILSOFT_ACCESS_TOKEN`, yetkili kullanıcının sağlayıcıdan aldığı API erişim belirtecidir.

```sh
curl --request PUT http://127.0.0.1:5080/api/v1/admin/branches/1/price-rule \
  --header "Authorization: Bearer ${BILSOFT_ACCESS_TOKEN}" \
  --header 'Content-Type: application/json' \
  --data '{"expectedVersion":1,"spread":0.02}'
```

Geçerli oturum yoksa 401, şube yetkisi veya kural kaydı yoksa 404, istek alanları eksik ya da geçersizse 400 döner. Yetkili yazımda eski sürüm 409 döner. Yeni makasla geçerli fiyat üretilemiyorsa veya taze kur yoksa yazım 422 ile reddedilir. Fiyat deposu erişim hatası 503 döner. Başarılı işlem kuralı ve güncel yayını yeni sürüme taşır, kullanılan kur snapshot'ını korur ve denetim kaydını aynı transaction'da ekler. Aynı makas, güncel `expectedVersion` ile gönderilirse 200 ve `unchanged` döner. Makas değiştiren kullanıcı işlemlerinin giriş noktası bu API'dir. Yerel `pricing rule` operatör komutu DB regresyonlarında kullanılabilir.

Yönetim oturumu kabulü [açık iş listesinde](docs/verification/authorization/README.md#gerçek-oturum-kabulü) kayıtlıdır. Yerel test hostu ayrı test derlemesini ve sentetik üyelikleri kullanır.

## PostgreSQL ve yönetim API'si testleri

`initdb`, `pg_ctl`, `psql`, Python 3 ve Release API derlemesiyle her gerçek DB senaryosu ayrı bir yerel test kümesinde çalıştırılabilir.

```sh
(
  for case in DB-01 DB-02 DB-03 DB-04 DB-05 'DB-05[constraints]' S-02; do
    python3 tests/integration/postgres_pricing.py "$case" || exit
  done
)
```

Yönetim testlerinden önce `dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release` komutuyla test hostunu ve API'yi derle.

```sh
(
  for case in AUTH-01 AUTH-02 AUTH-03 AUTH-04 'API-02[postgres]' API-03 'API-03[no-fresh-rate]' 'API-03[missing-spread]' API-04 'API-04[concurrent]'; do
    python3 tests/integration/postgres_pricing.py "$case" || exit
  done
)
```

Koşu kayıtları [PostgreSQL doğrulaması](docs/verification/postgres/README.md) ve [yetki doğrulaması](docs/verification/authorization/README.md) altında yer alır.

## Duman testleri

API ve web süreçleri çalışırken proje kökünden çalıştır. API hazırlık ucu ayrıca S-02 koşusunda doğrulanır.

```sh
node --test tests/integration/live.test.mjs tests/e2e/home.test.mjs
```

API entegrasyon testleri `tests/integration/`, web HTTP testleri `tests/e2e/` ve birim testleri `tests/unit/` altında yer alır.

## Playwright fiyat ekranı testleri

Release API ve web üretim derlemelerini hazırla. Her örnek kendi PostgreSQL kümesini, gerçek ASP.NET Core API'sini ve Next.js üretim sunucusunu açar. Playwright Chromium'u yükleyip proje kökünden örnekleri çalıştır.

```sh
npm --prefix src/web exec -- playwright install chromium
(
  for case in WEB-01 WEB-02 WEB-03 'WEB-04[older-http]' 'WEB-04[reconnect]' WEB-05 'WEB-05[16x9]' 'WEB-05[9x16]'; do
    python3 -B tests/e2e/run_price_screens.py "$case" --evidence "artifacts/manual/browser/$case" --report "artifacts/manual/playwright/$case.json" || exit
  done
)
```

Kurulu Google Chrome ile koşmak için `PLAYWRIGHT_CHANNEL=chrome` kullan. [Koşu kayıtlarında](docs/verification/web/README.md) iki ekranın ölçümleri ve ekran görüntüleri yer alır.

`WEB-GOLD[refresh]` ve `WEB-GOLD[retention]` için ayrıca Release test projesini derle. Aynı koşucu bu senaryolarda yalnızca dış GoldAPI HTTP taşımasını kontrollü yanıtlarla değiştirir. PostgreSQL, API ve Next.js üretim akışı kullanılır. Sağlayıcı anahtarı ve internet bağlantısı gerekmez.

## Demo fiyat testleri

Fiyat regresyonları bir .NET konsol projesinde çalışır. API kontrolleri Kestrel’i dinamik bir yerel portta ve `Testing` ortamında başlatır. Her örnek kendi saatini ve süreç belleğindeki fiyat durumunu kullanır.

```sh
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet run --project tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
```

Tek bir örnek için `-- 'U-05[90s]'` ekle. TRX almak için örnek olarak `-- --trx artifacts/manual/dotnet/unit.trx --unit` ekle. Koşu kayıtları [demo fiyat doğrulaması](docs/verification/prices/README.md) altında yer alır.


### Stoktan TV yayını

020 geçişinden sonra API ve web uygulamasını güncelleyin. Katalog yazma yetkisiyle **Stok → Ürün kartları → TV yayını** bölümünde bir ila üç fotoğraf seçip **TV’de göster** seçeneğini kaydedin. Her dosya JPEG, PNG veya WebP biçiminde ve en fazla 15 MB olabilir. Panel uzun kenarı 1600 piksele kadar küçültür ve fotoğrafları JPEG olarak PostgreSQL'e kaydeder. Yayını kapatmak fotoğrafları saklar.

**TV ekranını aç** ilgili şubenin `/tv/{slug}` sayfasına gider. Seçili ve satılabilir stoğu olan kartların adları, satış fiyatları ve fotoğrafları herkese açıktır. Ekran listeyi beş saniyede bir yeniler. Altın fiyatları 15 saniye tam boy gösterilir. Ardından SKU sırasıyla her fotoğraf üç saniye gösterilirken altınlar altta kalır. Stok biterse ürün gizlenir ve stok yenilenince geri döner. Ürün yayını alınamazsa ekran altın fiyatlarında kalır.
