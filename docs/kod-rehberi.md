# Kod haritası ve düzenleme rehberi

Bilsoft Kuyumculuk, ASP.NET Core API'si, PostgreSQL fiyat deposu ve Next.js web uygulamasından oluşur. Mevcut akış şube başına has gram altının Türk lirası cinsinden satış fiyatını yayımlar. TV ve vitrin ekranları aynı fiyatı kullanır. Yönetim API'si şubeye yetkili kullanıcıların satış makasını değiştirmesini sağlar.

## Fiyatın kaynaktan ekrana yolu

```mermaid
flowchart LR
    A["pricing rate komutu"] --> B["PostgresPriceStore"]
    Y["Yönetim API'si · PUT"] --> B
    B --> C["PostgreSQL · kur, kural ve güncel yayın"]
    C --> D["ASP.NET Core kamu fiyat ucu"]
    D --> E["Next.js fiyat vekili"]
    E --> F["usePublicPrice"]
    F --> G["TV / Vitrin"]
```

1. **Kur teslimi.** `Program.cs`, `pricing rate` çağrısını `PricingOperator` sınıfına gönderir. Operatör işletme UUID'sini, şube kimliğini, ham kuru ve gözlem zamanını ayrıştırır. Depo işletme ile şube ilişkisini denetler ve o şubenin yazım kilidini alır. [Program](../src/api/Program.cs) · [Operatör](../src/api/Pricing/PricingOperator.cs) · [PostgreSQL deposu](../src/api/Pricing/PostgresPriceStore.cs)
2. **Hesap ve kayıt.** `PriceCalculator.Calculate`, ham kuru `1 + spread` ile çarpar ve sonucu 5 TL'nin üst katına yuvarlar. Tam kat aynı kalır. 5000 TL ve `0.01` makas, 5050 TL üretir. Kur snapshot'ı ve güncel yayın aynı PostgreSQL işlemiyle kaydedilir. Her kabul edilen yeni gözlem yayın sürümünü artırır. [Hesap](../src/api/Pricing/PriceCalculator.cs) · [Fiyat kararı](adr/0002-fiyat-sozlesmesi.md)
3. **Kamu okuması.** API, URL'deki slug ile şubeyi bulur. Depo bir veritabanı işlemine şube kapsamını atayıp güncel yayını kaynak zamanlarıyla okur. `PricePresentation` tutarı noktalı, iki ondalık basamaklı metne çevirir ve güncelliği hesaplar. [API](../src/api/ApiApplication.cs) · [Sunum](../src/api/Pricing/PricePresentation.cs)
4. **Web okuması.** Tarayıcı kendi web sunucusundaki fiyat adresini çağırır. Next.js bu isteği API'ye iletir. `usePublicPrice` açılışta, beş saniyede bir ve ağ bağlantısı geri geldiğinde fiyatı okur. Ekran tutarı, durum kodunu, gözlem zamanını ve yayın sürümünü gösterir. [Vekil uç](<../src/web/app/api/v1/public/stores/[slug]/prices/route.ts>) · [Fiyat kancası](../src/web/app/price-display/use-public-price.ts) · [Ekran](../src/web/app/price-display/price-display.tsx)

Ekran yolları `/tv` ve `/vitrin` ile başlar. Şube yoksa `demo` seçilir. İkinci sentetik şube için `/tv/demo-b` veya `/vitrin/demo-b` açılır. Tanınmayan ekran adı ve fazladan yol parçası sayfada 404 üretir. Tek slug içeren geçerli ekran yolu açılır ve fiyat adresinden geçerli yayın geldiğinde ekran dolar. [Ekran yönlendirmesi](<../src/web/app/[screen]/[[...store]]/page.tsx>)

### Güncellik ve sürümler

| Alan veya kural | Karşılığı |
| --- | --- |
| `observedAt` | Ham kurun kaynakta gözlendiği UTC anı. |
| `receivedAt` | API deposunun kur olayını aldığı UTC anı. |
| `freshUntil` | `observedAt + 90 saniye`. Bu andan itibaren yayın `STALE` görünür. |
| `serverTime` | API yanıtının üretildiği an. Tarayıcı bunu `freshUntil` ile karşılaştırır. |
| `ruleVersion` | Şubenin makas kuralı sürümü. Yönetim PUT isteği, düzenlemeye başlanan sürümü `expectedVersion` olarak gönderir. |
| `publicationVersion` | Şubenin ekrana ulaşan fiyat yayını sürümü. Yeni kur ve geçerli makas değişikliği bu sürümü artırır. |
| `FRESH` / `STALE` / `UNAVAILABLE` | Geçerli yayın 90 saniye boyunca günceldir. Süre dolunca son tutar bayat durumuyla gösterilir. Yayın oluşmadan fiyat ve zaman alanları boştur. |

Tarayıcı kalan süreyi `freshUntil - serverTime` ile bulup istek başlangıcındaki monoton saatine bağlar. Böylece yanıt gecikmesi güncellik süresini uzatamaz. Ağ kesilince son geçerli yayın bellekte kalır ve süreölçeri durumunu `STALE` yapabilir. Daha düşük sürümlü gecikmiş yanıt elenir. Makas değişikliğinde aynı kaynak zamanı kullanılıyorsa mevcut bitiş süresi korunur. Şube değişince ekran bileşeni yeniden kurulur. [Güncellik kararı](adr/0003-kur-yasi.md) · [Tarayıcı mantığı](../src/web/app/price-display/use-public-price.ts)

### Makas nasıl değişir

1. Yönetim isteğinin JWT erişim belirteci doğrulanır. `sub` kimliğiyle şube üyeliği aranır. Makas yazımı için `can_manage_price_rule` gerekir. [API kurulumu](../src/api/ApiApplication.cs) · [Yönetim uçları](../src/api/Pricing/PriceRuleEndpoints.cs)
2. Depo şubenin yazım kilidini alır ve son kural sürümünü okur. `expectedVersion` eskiyse 409 döner. Sürüm geçerliyse ve makas aynıysa `unchanged` döner. Makas değişiyorsa son kaynak gözleminin taze olması ve yeni fiyatın hesaplanabilmesi gerekir. [Kural yazımı](../src/api/Pricing/PostgresPriceStore.cs)
3. Yeni kural, aynı kur snapshot'ını kullanan yeni yayın ve denetim satırı tek veritabanı işleminde kalıcılaşır. Yazım yarıda hata verirse işlem geri alınır. Aynı beklenen sürümle gelen yarışan isteklerden biri yazabilir. [Şube yetki kararı](adr/0004-kiraci-ve-yetki.md) · [Atomiklik ve yarış testleri](../tests/integration/postgres_pricing.py)

## HTTP ve operatör sözleşmesi

| Giriş | Girdi | Çıktı ve hata davranışı |
| --- | --- | --- |
| `GET /health/live` | İstek gövdesi gerekmez. | API çalışırken 200 ve `{"status":"ok"}`. |
| `GET /health/ready` | İstek gövdesi gerekmez. | Yazılabilir PostgreSQL bağlantısı, gerekli nesne izinleri ve RLS etkinse 200 `ready`. Eksik ayar, DB hatası veya iki saniyelik sınırda 503 `not_ready`. |
| `GET /api/v1/public/stores/{slug}/prices` | Kamuya açık şube slug'ı. | Bilinen şube için 200 ve `serverTime` ile `prices`. Bilinmeyen şube 404, depo erişim hatası 503. |
| `GET /api/v1/admin/branches` | JWT erişim belirteci. | Doğrulanmış `sub` için şube kimliği, slug ve makas yönetim izni. Üyelik yoksa boş liste, oturum yoksa 401, depo erişim hatasında 503. |
| `GET /api/v1/admin/branches/{branchId}/price-rule` | Sayısal şube kimliği ve JWT. | 200 ve `ruleVersion` ile `spread`. Oturum yoksa 401, izin veya kural yoksa 404, DB hatasında 503. |
| `PUT /api/v1/admin/branches/{branchId}/price-rule` | Sayısal şube kimliği, JWT ve `{"expectedVersion":1,"spread":0.02}` biçiminde gövde. | 200 ve `updated` veya `unchanged`. Geçersiz gövde 400, oturum 401, yetki veya kayıt yokluğu 404, eski sürüm 409, taze kur veya hesaplanabilir fiyat yokluğu 422, depo hatası 503. Sürüm aritmetiği taşarsa 500. |
| Next.js `GET /api/v1/public/stores/{slug}/prices` | Tarayıcının çağırdığı aynı origin üzerindeki fiyat adresi. | Başarılı API gövdesini ve içerik türünü iletir. API'nin hata durumunu gövdesiz iletir, aktarım hatasında 503 verir. Tüm bu yanıtlarda `Cache-Control: no-store` kullanılır. |

Kamu fiyat satırı `symbol`, `amount`, `unit`, `direction`, `status`, `publicationVersion`, `observedAt`, `receivedAt` ve `freshUntil` alanlarından oluşur. Mevcut değerler `XAU_FINE_GRAM`, `TRY_PER_FINE_GRAM` ve `SELL` olarak sabittir. `UNAVAILABLE` durumunda tutar, yayın sürümü ve üç zaman alanı JSON `null` olur. Makas ve ham kur özel depoda tutulur. [Yanıt tipleri](../src/api/Pricing/PriceResponse.cs) · [Kamu sözleşmesi testi](../tests/integration/PriceApiTests.cs)

| Operatör komutu | Parametreler ve etkisi |
| --- | --- |
| `pricing rate` | İşletme UUID'si, pozitif şube kimliği, ham tutar ve gözlem zamanı. Doğrulanmış kur yeni snapshot ve yayın üretir. Yinelenen, daha eski, gelecekteki veya hesaplanamayan kur reddedilir. |
| `pricing rule` | İşletme UUID'si, pozitif şube kimliği, pozitif beklenen kural sürümü ve yeni makas. Yerel operatör ve DB regresyonları bu girişi kullanır. İşletme ile şube eşleşir ve aynı ortak kural yazımı uygulanır. |

Operatör sonucu stdout'a JSON olarak yazar. Çıkış kodu 0 başarı, 1 yapılandırma/DB/sayısal hata, 2 kullanım hatası, 3 sürüm çakışması ve 4 iş kuralı reddidir. Kullanım bilgisi ve varsa SQLSTATE bilgisi stderr'e gider. Ondalık girdilerde nokta kullanılır. [Operatör uygulaması](../src/api/Pricing/PricingOperator.cs) · [Kurulum ve komut örneği](../README.md#postgresql-fiyat-akışı)

## Kaynak dosyaları

### ASP.NET Core API

| Dosya | İçerik ve düzenleme noktası |
| --- | --- |
| [Program.cs](../src/api/Program.cs) | Çalıştırma argümanına göre Kestrel veya operatör modu seçilir. |
| [ApiApplication.cs](../src/api/ApiApplication.cs) | `Build` saat, JWT, depolar ve HTTP yollarını kurar. `ApplicationDatabaseSettings` uygulama rolü ve host ayarını doğrular. `CheckReadinessAsync`, `NotReady` ve `GetPricesAsync` canlılık yolundan bağımsız hazırlık ve kamu okuma davranışını belirler. `Testing` ortamında açıkça seçilen demo burada bağlanır. |
| [PriceCalculator.cs](../src/api/Pricing/PriceCalculator.cs) | `Calculate` ham tutar, birim ve makas alır. Yuvarlanan `decimal` döner. Geçersiz girdi veya taşmada `null` döner. |
| [PricePresentation.cs](../src/api/Pricing/PricePresentation.cs) | `Build` sunucu saati ve isteğe bağlı yayın alır. Durum, iki basamaklı tutar ve `freshUntil` ile kamu yanıtı üretir. Sembol, yön ve güncellik süresi burada tanımlıdır. |
| [PriceResponse.cs](../src/api/Pricing/PriceResponse.cs) | `PriceResponse` ve `PublishedPrice` kamu JSON'unun veri modelleridir. |
| [PostgresPriceStore.cs](../src/api/Pricing/PostgresPriceStore.cs) | `IsReadyAsync` izinleri, `ReadAsync` kamu yayınını ve `GetRuleAsync` özel kuralı okur. `PublishRateAsync` kur teslimini, iki `ChangeRuleAsync` girişi ise yönetim ve operatör yetki akışlarını yürütür. `ChangeScopedRuleAsync` doğrulama, sürüm artışı, yayın ve denetim yazımını yapar. |
| [PriceRuleEndpoints.cs](../src/api/Pricing/PriceRuleEndpoints.cs) | `MapPriceRuleEndpoints` yönetim yollarını bağlar. `GetAsync` ve `PutAsync` doğrulanmış kimliği ve girdiyi depoya aktarır, sonucu HTTP'ye çevirir. `RuleChange` istek alanlarını tanımlar. |
| [PricingOperator.cs](../src/api/Pricing/PricingOperator.cs) | `RunAsync`, `TryDecimal`, `Usage` ve `WriteResult` operatör parametrelerini, JSON çıktısını ve çıkış kodunu yönetir. |
| [DemoPriceStore.cs](../src/api/Pricing/DemoPriceStore.cs) | `TryAccept`, `TrySetSpread` ve `Read` sentetik testler için makası ve son sürümü bellekten yönetir. |
| [DemoRateProvider.cs](../src/api/Pricing/DemoRateProvider.cs) | `Deliver` ham kur ve gözlemden UTC zaman içeren `RateSnapshot` oluşturur ve bellekteki depoya verir. Gerçek kur sağlayıcısı için mevcut giriş operatör komutudur. |
| [Bilsoft.Kuyumculuk.Api.csproj](../src/api/Bilsoft.Kuyumculuk.Api.csproj) | API'nin .NET hedefi, JWT ve Npgsql paketleri. |
| [packages.lock.json](../src/api/packages.lock.json) | API NuGet bağımlılıklarının kilit dosyası. `dotnet restore --locked-mode` bu kaydı kullanır. |

PostgreSQL deposunda `HasBranchPermissionAsync` işlem için `sub` ayarlar ve üyeliği doğrular. `LockBranchAsync` operatörün işletme-şube ilişkisinden başlayarak `LockAndScopeBranchAsync` ile yazım kilidini, `SetBranchScopeAsync` ile işlem kapsamını kurar. `ReadWriteStateAsync` son kural ve varsa son snapshot'ı yükler. `WritePublicationAsync` şube başına tek güncel satırı ekler veya günceller. `ToPostgresTimestamp` UTC zamanı mikrosaniyeye indirir. `Command` ile `ExecuteAsync` işlem bağlamında parametreli SQL yürütür. Erken dönüşlerde veya yazım hatasında commit edilmeyen işlem kapatılır. [Depo ve ortak sorgular](../src/api/Pricing/PostgresPriceStore.cs)

### PostgreSQL

| Dosya | İçerik ve düzenleme noktası |
| --- | --- |
| [roles.sql](../db/roles.sql) | PostgreSQL yöneticisinin yeni kurulumda oluşturduğu şema sahibi `bilsoft_migration` ve çalışma rolü `bilsoft_app`. |
| [001_pricing.sql](../db/migrations/001_pricing.sql) | `branch` kamu slug'ını işletme ve şubeye bağlar. `rate_snapshot` ham kuru ve zamanlarını, `price_rule` makas geçmişini, `current_publication` son satış tutarını, `rule_audit` makas değişiklik kayıtlarını saklar. İlk kısıtlar, RLS ve uygulama izinleri burada kurulur. |
| [002_branch_authorization.sql](../db/migrations/002_branch_authorization.sql) | `branch_membership`, kullanıcı-şube ilişkisini ve yönetim iznini tutar. Sınırlı şube okuma yetkisi, `branch_in_business` ve yönetim işlemlerindeki üyelik kısıtı burada kurulur. |
| [001_synthetic_branches.sql](../db/fixtures/001_synthetic_branches.sql) | `demo` ve `demo-b` şubeleri ve ilk makasları. Kur snapshot'ı eklemek için `pricing rate` çalıştırılır. |

Şube filtreleri `pricing.branch_id`, yönetim üyeliği `pricing.auth_subject` işlem ayarını kullanır. İşlem kapanınca bu bağlamlar temizlenir. API rolüne `branch` tablosunda yalnız `id` ve `slug` sütunları, fiyat tablolarında ilgili okuma/yazma izinleri verilir. Şema üzerinde kalıcı değişiklik için mevcut kurulumlara da uygulanabilecek sıralı bir migration eklenir ve hazırlık denetimiyle birlikte gözden geçirilir. [Şube yetkisi migration'ı](../db/migrations/002_branch_authorization.sql) · [Havuz izolasyonu testi](../tests/integration/PriceAuthorizationTests.cs)

### Next.js web uygulaması

| Dosya | İçerik ve düzenleme noktası |
| --- | --- |
| [layout.tsx](../src/web/app/layout.tsx) | Belge dili, sekme başlığı ve tüm sayfalara ortak stiller. |
| [page.tsx](../src/web/app/page.tsx) | Ana sayfada kullanıcının gördüğü başlık. |
| [globals.css](../src/web/app/globals.css) | Ortak renkler, yazı tipi, temel başlık ve ana sayfa yerleşimi. |
| [Ekran yönlendirmesi](<../src/web/app/[screen]/[[...store]]/page.tsx>) | `PricePage` ekran ve slug parametrelerini alır, yol doğrulaması ve varsayılan şube seçimi yapar. |
| [Fiyat vekili](<../src/web/app/api/v1/public/stores/[slug]/prices/route.ts>) | `GET` dinamik slug için API URL'sini kurar. İstek iptali, sekiz saniyelik aktarım sınırı, hata durumları ve önbellek davranışı burada tanımlıdır. |
| [use-public-price.ts](../src/web/app/price-display/use-public-price.ts) | `usePublicPrice` şube için son geçerli fiyatı tutar. İç `refresh` sorguyu yönetir, `readPublication` JSON'u doğrular, `acceptPublication` gelen sürümü mevcut yayınla birleştirir. Yanıt geçersizse mevcut yayın korunur. |
| [price-display.tsx](../src/web/app/price-display/price-display.tsx) | `PriceDisplay` ekran türü ve slug ile çalışır. Başlık, durum metinleri, satış birimi, İstanbul saati ve erişilebilir fiyat alanları burada düzenlenir. |
| [price-display.module.css](../src/web/app/price-display/price-display.module.css) | TV ve vitrin yerleşimleri, tutarın boyutu, durum renkleri ve dar/dik ekran uyumu. |
| [package.json](../src/web/package.json) | `dev`, `build`, `start` komutları, Node/npm sürüm gereksinimleri, Next.js ve Playwright paketleri. |
| [package-lock.json](../src/web/package-lock.json) | `npm ci` tarafından kullanılan kesin paket çözümlemesi. |
| [.npmrc](../src/web/.npmrc) | Uyumlu Node/npm sürümü zorunluluğu. |
| [tsconfig.json](../src/web/tsconfig.json) | TypeScript kontrol hedefi, sıkı tip denetimi, modül çözümleme ve Next.js tip dosyaları. |

### Ortam ve proje kökü

| Dosya veya ayar | Nerede etkili |
| --- | --- |
| [global.json](../global.json) | Kullanılacak .NET SDK sürümünü sabitler. API ve test projelerinin hedef framework'ü kendi `.csproj` dosyalarında tanımlıdır. |
| [.nvmrc](../.nvmrc) | Node sürümü seçimi ve CI Node kurulumu. npm sürümü ayrıca `package.json` ve CI kurulum adımında tanımlıdır. |
| [.env.example](../.env.example), `ASPNETCORE_URLS` | API dinleme adresi. README'deki yerel başlatma adımı örneği `.env` olarak kopyalayıp kabuktan yükler. |
| `ConnectionStrings__Pricing` | API ve operatör için Npgsql bağlantısı. `Host`, veritabanı ve `Username=bilsoft_app` kurulum ortamında verilir. |
| `Authentication__Authority`, `Authentication__Audience` | Yönetim JWT'sinin doğrulandığı sağlayıcı ve hedef kitle. |
| `PANEL_ORIGIN`, `PANEL_OIDC_*` | Panelin HTTPS origin'i, sağlayıcı keşfi ve istemci ayarları. [Panel yapılandırması ve yerel kabul](../README.md#panel-oturumu-ve-makas) |
| `PRICING_API_URL` | Next.js sunucusunun ulaştığı API kökü. Varsayılan `http://127.0.0.1:5080`. |
| `DemoPrices__Enabled`, `DemoPrices__SeedEnabled`, `DemoPrices__Amount`, `DemoPrices__Spread` | `Testing` ortamındaki bellek içi senaryonun etkinleştirilmesi, ilk kur eklenmesi, ham tutarı ve makası. |
| [.gitignore](../.gitignore) | Yerel `.env` dosyalarını, derleme ürünlerini, bağımlılık klasörlerini ve test çıktılarını Git dışında tutar. |

Kilit dosyaları paket yöneticileri tarafından üretilir. Katı JSON biçiminde veya yalnızca sürüm değeri okuyan dosyalarda ayar açıklamaları bu rehberde yer alır. `bin/`, `obj/`, `.next/`, `node_modules/` ve `next-env.d.ts` derleme veya kurulum ürünleridir. Kaynak düzenlemeleri üstteki proje dosyalarına yapılır. [Kurulum ve çalıştırma](../README.md#kurulum-ve-derleme)

## Test ve CI haritası

| Dosya | İçerik ve düzenleme noktası |
| --- | --- |
| [verify.yml](../.github/workflows/verify.yml) | GitHub Actions sürümleri ve PostgreSQL araçlarını kurar, ortak koşucuyu çağırır, çıktı arşivini yükler. Kontrollü hata koşusu `failure_probe` ile seçilir. |
| [verify.py](../tests/verify.py) | `Run` çevre bilgisi, komut, süre, çıkış kodu ve raporları toplar. `verify` hazırlık sırasını, `smoke` duman sürecini, `failure_probe` kontrollü hata kanıtını yönetir. |
| [Bilsoft.Kuyumculuk.PriceTests.csproj](../tests/Bilsoft.Kuyumculuk.PriceTests.csproj), [packages.lock.json](../tests/packages.lock.json) | API'ye referans veren .NET test konsolu ve onun kilitli bağımlılıkları. |
| [PriceTestRunner.cs](../tests/PriceTestRunner.cs) | Test seçimi, `Equal` assertion yardımcısı, sentetik `TestClock`, test sonucu ve CLI çıkış kodu. `--unit`, `--api`, kimlik seçimi ve `--trx` burada ayrıştırılır. |
| [TrxReport.cs](../tests/TrxReport.cs) | Test tanımlarını, zamanları, sonuçları, hataları ve toplamları TRX biçiminde yazar. |
| [PriceUnitTests.cs](../tests/unit/PriceUnitTests.cs) | `U-01`–`U-08`. Makas, yuvarlama, geçersiz giriş, 89/90/91 saniye, teslim gecikmesi ve kur sırası. |
| [PriceApiTests.cs](../tests/integration/PriceApiTests.cs) | `API-01[demo]`, `API-01[unknown]` ve `API-02` sınır örnekleri. Gerçek HTTP sunucusuyla bellek içi depo. |
| [PriceAuthorizationTests.cs](../tests/integration/PriceAuthorizationTests.cs), [branch_memberships.sql](../tests/integration/branch_memberships.sql) | Sentetik test oturumu, şube üyelikleri ve aynı Npgsql bağlantısının commit ve rollback sonrası kapsam temizliği. |
| [postgres_pricing.py](../tests/integration/postgres_pricing.py) | Geçici PostgreSQL yönetimi, HTTP ve CLI yardımcıları, boş migration, kalıcılık, eşzamanlılık, geri alma, RLS ve yönetim senaryoları. `CASES` hangi kimliğin hangi fonksiyonu çalıştırdığını gösterir. |
| [live.test.mjs](../tests/integration/live.test.mjs), [home.test.mjs](../tests/e2e/home.test.mjs) | `S-01` Node HTTP örnekleri. Canlılık, yöntem kısıtı, eksik yol, ana sayfa ve bilinmeyen ekran. |
| [run_price_screens.py](../tests/e2e/run_price_screens.py) | Senaryoya özel PostgreSQL, API ve Next.js süreçlerini başlatır. Ekran örneğine göre ilk kuru hazırlar, Playwright'ı çağırır ve JSON raporu yazar. |
| [price_screens.mjs](../tests/e2e/price_screens.mjs) | Playwright ekran kontrolleri. İlk sorgu, makas güncellemesi, ağ kesintisi, gecikmiş yanıt, veri yokluğu, yatay ve dikey sığma. |

Normal doğrulama komutu proje kökünden `python3 -B tests/verify.py --output artifacts/ci/normal`. Her tekrar için kullanılmamış bir çıktı dizini seçilir. `index.json` adım sonucu ve log yolunu, `dotnet/` TRX raporlarını, `playwright/` ekran sonuçlarını, `browser/` görüntü ve hata izlerini içerir. Sonuç kimliklerinin birebir eşlemesi katalogda yer alır. [Çalıştırma seçenekleri](../README.md#yerel-ve-ci-doğrulaması) · [Test kataloğu](verification/catalog.md) · [Test ve yayın kararı](adr/0005-test-ve-yayin.md)

## Bir değişiklik yapacağında

| Değişiklik | Başla ve doğrula |
| --- | --- |
| Ana sayfa metni veya sekme başlığı | Sayfa için [page.tsx](../src/web/app/page.tsx), sekme için [layout.tsx](../src/web/app/layout.tsx). Metin gereksinimi değiştiğinde `S-01[web-home]` beklentisini güncelle. |
| TV/vitrin metni, renkleri veya boyutu | [price-display.tsx](../src/web/app/price-display/price-display.tsx) ve [CSS modülü](../src/web/app/price-display/price-display.module.css). `WEB-01`, `WEB-05[16x9]` ve `WEB-05[9x16]` ile kontrol et. |
| Sorgu sıklığı, çevrimdışı davranış veya eski yanıt | [use-public-price.ts](../src/web/app/price-display/use-public-price.ts). Vekil zaman aşımı için [route.ts](<../src/web/app/api/v1/public/stores/[slug]/prices/route.ts>). `WEB-01`, `WEB-03`, `WEB-04[older-http]` ve `WEB-04[reconnect]` örneklerini koş. |
| Güncellik süresi | Sunucu süresi [PricePresentation.cs](../src/api/Pricing/PricePresentation.cs) içinde. Depo aynı süreyi makas yazımında kullanır. 90 saniye beklentisi olan `U-05`, `API-02`, `AUTH-04` ve `WEB-03` örneklerini yeni eşikle gözden geçir. |
| Yuvarlama ve satış formülü | [PriceCalculator.cs](../src/api/Pricing/PriceCalculator.cs). `U-01`–`U-04`, `API-03`, `DB-03` ve `WEB-02` ile doğrula. |
| Tek şubenin makası | Yönetim API'sinden önce GET ile güncel sürümü al, sonra aynı sürümle PUT yap. Başlangıç verisiyle çalışıyorsan [fixture](../db/fixtures/001_synthetic_branches.sql) yeni sentetik kurulumun varsayılan makasını belirler. `API-03` ve `API-04[concurrent]` ilgili regresyonlardır. |
| Yeni ürün, sembol veya satış yönü | [PricePresentation.cs](../src/api/Pricing/PricePresentation.cs), [PriceCalculator.cs](../src/api/Pricing/PriceCalculator.cs), depo/migration, istemcideki filtre ve ekran başlığını birlikte incele. Mevcut şema ve yayın seçimi şube başına tek fiyat akışına göre tasarlanmıştır. |
| Şube yetkisi veya kimlik sağlayıcısı | [PriceRuleEndpoints.cs](../src/api/Pricing/PriceRuleEndpoints.cs), [ApiApplication.cs](../src/api/ApiApplication.cs), depo ve [yetki migration'ı](../db/migrations/002_branch_authorization.sql). `AUTH-01`–`AUTH-04`, `API-03` ve `API-04[concurrent]` kapsamı doğrular. Gerçek sağlayıcıyla kabul durumu [yetki kayıtlarında](verification/authorization/README.md#gerçek-oturum-kabulü) takip edilir. |
| DB şeması veya sorgu | [db/migrations](../db/migrations/) ve [PostgresPriceStore.cs](../src/api/Pricing/PostgresPriceStore.cs). Migration, `S-02`, `DB-01`–`DB-05` ve `DB-05[constraints]` örnekleriyle boş kurulum, izin ve kalıcılığı doğrula. |
| Paket, SDK veya CI bağımlılığı | Kök sürüm dosyalarını, ilgili proje/paket tanımını, kilit dosyasını ve [verify.yml](../.github/workflows/verify.yml) adımlarını kontrol et. README'deki normal doğrulama komutu tüm bileşenleri birlikte kurup çalıştırır. |

Kod akışını aramaya `rg -n 'PublishRateAsync|ChangeScopedRuleAsync|readPublication' src` ile başlayabilirsin. Bir testin bağlı olduğu fonksiyonu bulmak için örneğin `rg -n -F 'WEB-04[older-http]' tests docs/verification/catalog.md` çalıştır.
