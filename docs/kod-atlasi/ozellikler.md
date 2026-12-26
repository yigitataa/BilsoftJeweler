# Bilsoft Kuyumculuk · Özellikler ve teknoloji kararları

## Uygulama nasıl başlıyor?

**İzlenecek yol** · `Program.cs` → `ApiApplication.cs` → `DatabaseCommands.cs` → `001_pricing.sql`. Next.js ayrı bir web süreci. Tarayıcı /api/panel üzerinden Next.js'e, Next.js yönetim API'sine, API de Npgsql üzerinden PostgreSQL'e gider. Fiyat ve TV için ayrı kamu yolları var. Web'in typescript tipleri, ASP.NET'in modelleri ve veritabanı kısıtları ayrı katmanlarda uygulanır.

**İki çalışma biçimi** · İlk argüman pricing ise Kestrel'i dinlemeye almadan operatör çalışır. Öteki durumda Build bağımlılıkları kaydeder, yolları bağlar ve RunAsync sunucuyu çalıştırır. Testing ile DemoPrices etkinliği birlikte bellek içi fiyat kaynağını seçer. Gerçek depo için uygulama rolü ve sunucu adı gerekir. Paylaşılan veri kaynağı bağlantı havuzunu yönetir. Her isteğin kendi işlem nesnesi vardır.

**Bir arıza nasıl görünür?** · /health/live süreç cevap verirse 200 döner. /health/ready fiyat deposunu iki saniye sınırıyla yoklar. Depo kurulu değilse veya erişim başarısızsa 503 dönebilir. Hazır yanıtı, örneğin fiş sağlayıcısının çalıştığı anlamına gelmez. Bağlantı sorununda önce bu iki yanıtı ayır.

**Neden bu sınır?** · ADR-01 tek API sürecini seçiyor. Satış, stok ve kasa aynı NpgsqlTransaction ile yazılabildiği için parçayı satıp tahsilatı kaybetme riski tek işlemle yönetiliyor. Dapper tekrarlanan sütun eşlemelerini azaltabilir. EF Core ve Npgsql sağlayıcısı ilişkileri ve değişiklik takibini üstlenebilir. İkisinde de işlem kapsamlı set_config ve kilit sırası korunmalı. Servisleri ayırma kararı alınırsa önce bağımsız okunabilen TV yayını denenebilir. Satışı ayırmak dağıtık hata telafisi gerektirir.

## Panel, giriş ve arayüz

**Akış** · `panel-sign-in.tsx` → `panel-auth.ts` → `panel-session.tsx` → `panel-nav.tsx`. Normal girişte sunucu OIDC uçlarını keşfeder. state dönüşü başlatılan girişle eşler. PKCE doğrulayıcısı kod değişiminde kullanılır. Dönüş yolu panelle sınırlandırılır. Erişim belirtecinin süresini okuyup şube API'sini çağırmak, API'nin yaptığı JWT doğrulamasıyla birlikte çalışır. Demo formunun ayrıca yerel ortam kapıları vardır.

**Tarayıcı sınırı** · Web süreci belirteci en çok dört parçaya böler. React şube listesini ve son geçerlilik anını kullanır. Adresteki sube ve sekmedeki seçim yalnız erişilebilir şubeler içinde anlamlıdır. Oturum sonlandığında seçim temizlenir. BroadcastChannel sekmeler arasında haber taşır. Menüde bir bağlantıyı gizlemek API yetkisi vermez. Yazma yollarındaki sameOrigin kontrolü, oturum kontrolünden ayrı bir adımdır.

**Görsel katman** · CSS Modules aynı adlı stillerin ekranlar arasında karışmasını önler. `gold-background.tsx` Bézier eğrilerinin yoğunluğunu ekran genişliğine göre değiştirir. `decimal-text.ts` tam kısmı BigInt ile biçimler, kesir metnini korur. Böylece uzun bir tutar sırf ekranda gösterilirken hassasiyet kaybetmez. Virgüllü kullanıcı girdisi ile noktalı API metnini ayır.

**Alternatifler** · Auth.js veya ASP.NET Core OpenIdConnect ile dönüş ve oturum kodunun bir bölümü hazır bileşenlere taşınabilir. Önce şube isteğinde 401, çoklu sekmeden çıkış ve sağlayıcı dönmediğinde bekleme davranışı karşılaştırılmalı. TanStack Query tekrar eden okuma, iptal ve yeniden denemeleri paylaşabilir. Sorgu anahtarına şube girmeli ve çıkışta özel veri temizlenmeli. React Hook Form ile Zod uzun formların alan doğrulamasını paylaşabilir. Sunucudaki para ve izin denetimleri yine gerekir. Tailwind sınıf tercihlerini standartlaştırır, baskı ve özel animasyonlar yine CSS gerektirebilir.

## Kullanıcılar, işletme ve şube izolasyonu

**Sözleşme** · `AccessEndpoints.cs` önce oturumdaki sub değerini ister. `AccessStore.cs` bunu işlem bağlamına yerleştirir. scopes ve directory yönetilen işletmeleri ve kullanıcıları döndürür. grant ile disable, hedef UUID ve pozitif expectedVersion alır. E-posta veya tarayıcının sunduğu rol etiketi bu sorgunun yerini tutmaz.

**Göç sırası neden önemli?** · `009_user_access.sql` önceki davet ve rol modelini kurar. `010_single_business_admin.sql` bu modeli değiştirir. Etkin yönetici kontrolü işletme kilidinden sonra tekrarlanır. Revizyon eskimişse conflict, son yönetici kapatılmak istenirse last_admin döner. Her ikisi de HTTP 409 olur. Yetki güncellemesi, üyeliklerin yenilenmesi ve denetim kaydı aynı işlemde gerçekleşir. İlk yönetici için `bootstrap_business_admin.sql` kullanılır. Son yöneticiyi koruma kuralı yönetici sayısına üst sınır koymaz.

**İkinci kontrol** · `DatabaseCommands.cs` içindeki set_config çağrılarının sonundaki true ayarı işlemin sonuyla sınırlar. RLS, yani satır düzeyinde güvenlik, sorguyu geçerli bağlama göre sınırlar. Aynı havuz bağlantısı başka kullanıcıya döndüğünde bir önceki şubeyi taşımamak burada kritik. Kamu slug çözümlemesi ile özel üyelik kontrolünü ayrı izle.

**Alternatifler** · ASP.NET authorization policy'leri ortak izin ifadelerini merkezileştirebilir. OpenFGA gibi ilişki tabanlı bir servis, işletme dışı ortak erişim kuralları çoğalırsa işe yarayabilir. Ek servis, devre dışı bırakmayla sonraki sorgu arasında tutarlılık problemi getirir. Değerlendirme örneği olarak aynı açık oturumla iki işletmeye gir, birindeki üyeliği kaldır ve diğerinin etkilenmediğini ölç.

## Ham kur, makas ve tek fiyat

**Kaynak** · `GoldApiSettings.cs` aralık verilmemişse 45 saniye seçer. `GoldApiFeed.cs` adına rağmen Trunçgil today.json okur. Update_Date değerini +03:00 kabul edip UTC'ye taşır. Gelecek zamanlı veriyi geçer. Alış ve Satış Türkçe sayılardan çevrilir, pozitiflik ve sıra kontrol edilir. 429 yanıtında daha uzun Retry-After beklemesi kullanılabilir. Hedef veya kural yoksa yenileme döngüsü durabilir. Eski sağlayıcı adı taşıyan testlerin varlığı canlı kaynağın kanıtı değildir.

**Hesabı elle izle** · `PriceCalculator.cs` için ham 5.001 TL ve makas 0,01 alınırsa çarpım 5.051,01 TL olur. Beşe bölümden kalan 1,01 çıkarılır ve 5 eklenir. Sonuç 5.055,00 TL. Ham 5.000 TL olsaydı çarpım 5.050 TL olur, kalan sıfır olduğu için adım eklenmezdi. Birim uyuşmazlığı, pozitif olmayan tutar veya taşma null üretir. `PricePresentation.cs` para metnini iki ondalıkla taşır.

**Kalıcı kayıt** · `PostgresPriceStore.cs` işletme ve şubeyi doğrular, yazımları kilitle sıralar. Kural sürümü düzenleme yarışını, yayın sürümü ekrandaki fiyat değişimini temsil eder. Yeni bir kur kuralı değiştirmeden yayını ilerletebilir. Aynı makas unchanged dönebilir. Eski sürüm 409 ve taze dayanak yokluğu 422 üretebilir. `PricingOperator.cs` üzerinden rate tutar ve gözlem zamanı, rule beklenen sürüm ve makas alır. CLI çıkışları 0 başarı, 1 altyapı veya taşma, 2 kullanım, 3 çakışma, 4 diğer retlerdir.

**Alternatifler** · BackgroundService tek süreçte az kurulum ister. API kopyaları artınca her biri kaynağı okuyabilir. Quartz.NET ile zamanlanmış tek görev veya ayrı Worker Service ile ortak lider seçimi bu tekrarı azaltabilir. Polly ile geçici hatalara gecikmeli deneme eklenebilir. Bir denemenin yeni gözlem sayılmaması ve 429 bütçesinin korunması gerekir. Para için decimal yerine kuruş cinsinden tam sayı seçilirse makas ve has gram ara hesabında kesirleri hangi adımda yuvarlayacağını ayrıca tanımla.

## Çoklu fiyat, manuel müdahale ve yayın seçimi

**Katmanlar** · `MarketEndpoints.cs` ve `PostgresMarketStore.cs` üzerinden kamu v2 ile panel aynı fiyat üretimini paylaşır. Yönetim ayrıca yayımlanan sembolleri ve düzenleme sürümlerini alır. Kamu okuması yalnız seçilenleri geçirir. Has gram, çeyrek, yarım, tam, gümüş, USD ve EUR için mağazanın alış ve satış yönleri ayrıdır. V1 tek has gram satışını korur.

**Öncelik** · Has gram satışına eski yayın bağlanır. Ziynette ilgili yönde doğrudan kotasyon varsa o kullanılır. `automatic.GetValueOrDefault(key) ?? derived` yalnız doğrudan değer yokken türetmeye düşer. Bayat ama var olan kotasyon da bu seçimi etkiler. Onaylı türetmede brüt gram × 0,9166 has gramdır. Alışta iskonto çıkarılıp alt kuruşa, satışta prim eklenip üst kuruşa gidilir. Yönün dayanağı otomatik has gramdır. Etkin manuel fiyat son aşamada yalnız kendi satırını örter.

**Sınırlar** · Manuel tutar en çok iki kesir hanesi, gerekçe kırpıldıktan sonra 1–500 karakter, süre 1–86.400 saniyedir. Birim sembole uymalı. Aynı sürümle ikinci yazan conflict görür. Seçimde sıra katalog sırasına çevrilir, tekrar eden kod reddedilir. `MarketPrices.cs` süresi bitmiş manuelin altındaki bayat otomatiği tekrar göstermeyip UNAVAILABLE döndürür. Önceden manuel yokken bayat otomatik STALE olarak kalabilir.

**Alternatifler** · Zod ya da OpenAPI'den üretilen istemci alan kaymalarını azaltabilir. Zaman ve öncelik kuralı için yine örnek tablosu gerekir. Redis ile şube bazlı okuma önbelleği yoğun yayında SQL yükünü azaltabilir. Anahtar kapsamı ve son geçerlilik zamanı korunmalı. Özel yanıttan kamu önbelleği üretmek yönetim alanlarını yanlışlıkla açabilir.

## TV, vitrin ve SignalR kararı

**Bugünkü yol** · `price-display.tsx` → `public-price-proxy.ts` → `MarketEndpoints.cs`. `use-market-prices.ts` açılışta, beş saniyede bir ve online olayında okur. Her yanıt dizi biçimi, birim, yön, tutar ve zaman bakımından sınanır. Geç tamamlanan eski istek ve geriye giden sunucu zamanı elenir. TV üç öne çıkan başlığı, vitrin ise kayan şeridi kullanır. Ürün fotoğrafları ayrı bir istek zinciridir.

**Ağ kesildiğinde** · Sunucu saatine göre 8 saniye ömrü kalan yanıt 2 saniyede geldiyse sayaç istek başlangıcına bağlı olduğundan yaklaşık 6 saniye kalır. Aynı kaynak ve bitişte Math.min önceki sınırı uzatmaz. Otomatik satır 90 saniyeyi doldurunca STALE olur. Manuel satırın kendi süresi bittiğinde tutar silinir. İleti taşıma teknolojisi değişse de bu yerel sayaç çalışmalı.

**Ne kadar kazanılabilir?** · N açık fiyat ekranında zamanlayıcılardan yaklaşık N/5 istek/s gelir. 100 ekranda 20 istek/s, günde 1.728.000 okuma yapar. İlk açılış, yeniden bağlanma, panel ve TV ürünleri hariçtir. Yeni yayın sorgulara göre eşit dağılıyorsa ek bekleme ortalama 2,5 saniyedir. Kaynağı 45 saniyede bir okumak ayrı bir gecikmedir. SignalR yalnız API'ye ulaşmış değişikliği daha çabuk duyurabilir. Bunlar model hesabıdır, ölçülmüş trafik değildir.

**SignalR deneyi** · 1. API'de bir hub ve şube yayınına abonelik ekle. Kamu grubuna yalnız yayımlanabilir değişiklik bildirimi gönder. 2. İstemci dinleyiciyi kurup gruba katıldıktan sonra v2 anlık görüntüsünü alsın. 3. Başarılı commit sonrasında bildirim gelince eşzamanlı bildirimleri birleştirip aynı GET'i yenilesin. 4. İlk bağlantı hatasını ayrıca ele al. Yeniden bağlantıda gruba tekrar katıl, görüntüyü yenile ve seyrek bir kontrol sorgusu tut. 5. Hub erişilemezse mevcut beş saniyelik yola dön. [Microsoft istemci rehberi](https://learn.microsoft.com/en-us/aspnet/core/signalr/javascript-client?view=aspnetcore-10.0)

**Nerede zorlaşır?** · Tek kaynak dosyasından birçok sembol güncellenebilir. Her yazıda tüm ekranlara GET yaptırmak ani yük üretir. Commit ile bildirim arasında süreç çökerse mesaj kaçabilir. PostgreSQL NOTIFY üzerinden güncelleme sinyali verilebilir, kalıcı teslim istenirse aynı işleme outbox satırı eklenebilir. Birden fazla API örneğinde bağlantı yönlendirmesi ve Redis backplane veya Azure SignalR Service işletimi hesaba girer. [PostgreSQL NOTIFY](https://www.postgresql.org/docs/current/sql-notify.html) · [SignalR ölçekleme](https://learn.microsoft.com/en-us/aspnet/core/signalr/scale?view=aspnetcore-10.0)

**Diğer adaylar** · Bu özellik yalnız sunucudan ekrana aktığı için SSE ve EventSource daha küçük bir ilk deney olabilir. Uzun HTTP yanıtının ara sunucuda tamponlanması kontrol edilmeli. Ham WebSocket çift yönlü özel protokol esnekliği verir, yeniden bağlanma ve ileti formatı ekibe kalır. Küçük mağazada mevcut REST, hata ayıklama ve dağıtım açısından basittir. [MDN EventSource](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)

**Karar testi** · Aynı kur dizisini 10, 100 ve 500 ekranla oynat. Commit ile ekrana yansıma arasındaki p50 ve p95 sürelerini, SQL sorgu sayısını, ağ baytlarını ve bağlantı başına belleği karşılaştır. Ağı kesip manuel fiyatı bitir ve başka şubeye geç. Kaçmış güncelleme, eski şubeden gelen fiyat veya süresi dolmuş tutar varsa taşıma değişimini durdur. Bunlar önerilen deneylerdir.

## Ürün kartı, tekil stok ve barkod

**İki kayıt** · `inventory.tsx` kart için SKU, ad, kategori, milyem ve TL fiyatını alır. `InventoryStore.cs` ve `003_inventory.sql` karttan fiziksel parçaya geçer. Aynı kartta çok parça olabilir. 12 gramlık taşlı bir üründe 10 gram metal ve 750 milyem varsa has ağırlık 7,500000 gramdır. Metal ağırlığı fiziksel ağırlığı aşamaz. Üretilen sütun aynı hesabı farklı veri giriş yollarında korur.

**Etikete giden yol** · `code128.ts` BK-D önekinden sonra 6, 8, 10 veya 12 rakam arar. Önek B kümesinde, rakam çiftleri C kümesinde kodlanır. Ağırlıklı toplamın 103'e bölümünden kalan kontrol simgesidir. Her desendeki çift indisler çizgi, tek indisler boşluktur. `stock-label.tsx` koordinatları baskıya taşır. Etiket ekranda iyi görünse de 50 × 25 mm gerçek baskı ve tarayıcı okuması ayrıca sınanmalı.

**Alternatifler** · JsBarcode veya bwip-js farklı barkod türleri istenirse özel desen tablosunu kaldırabilir. Geçişte başlangıç boşluğunu, en uzun kimliği ve modül genişliğini karşılaştır. Zebra yazıcı ağırlıklı mağazalarda ZPL doğrudan baskı sürücü ölçeğini azaltabilir. Donanım bağımlılığı ve tarayıcıdan yazıcıya erişim maliyeti artar.

## Stoktan TV'ye ürün fotoğrafı

**Akış** · `tv-editor.tsx` JPEG, PNG veya WebP'yi en çok 15 MiB iken açar. Uzun kenarı 1.600 piksele sınırlar, dört kalite adımıyla JPEG üretmeyi dener. `TvProducts.cs` bir ila üç kare, kare başına 32–1.000.000 bayt ve JPEG başlangıç/bitiş baytları arar. Bu kısa kontroller görüntünün bütünüyle çözülebildiğini kanıtlamaz. Güncellemede eski revizyon eşleşmezse reload_product dönebilir.

**Neden ayrı besleme?** · `020_tv_products.sql` içindeki tv_feed yalnız açık ve satılabilir parçası olan ürünleri döndürür. Liste kare sayısını taşır, tek fotoğraf revizyon ve açıyla okunur. `tv-products.ts` önce beş adım fiyat gösterir, sonra kareler arasında üçer saniyede ilerler. Liste okuması başarısızsa eski ilanı saklamak yerine listeyi temizler. Bu davranış fiyatın STALE kalmasından farklıdır.

**Alternatifler** · Az görselde bytea dizisi, kayıt ile fotoğrafı tek işlemde tutar. Yedek boyutu veya bant genişliği büyürse S3 uyumlu nesne deposu ve CDN düşünülebilir. Revizyonlu URL, yayından kaldırma, artık nesnelerin temizlenmesi ve önbelleğin son satılan parçayı kaç saniye daha gösterebildiği birlikte denenmeli. Sunucuda ImageSharp ile yeniden çözme de boyut ve işlemci bütçesi gerektirir.

## Kasa, sayım farkı ve yeniden açma

**Günün hesabı** · `CashAmounts.cs` para metnini en çok iki ondalıkla kabul eder, CashClock UTC anını İstanbul iş gününe çevirir. `CashStore.cs` içinde SignedCash ve SignedCard farklı toplamlar üretir. Örneğin 1.000 açılış + 200 nakit satış − 50 masraf = 1.150 beklenen nakit. Ayrıca 300 TL kart tahsilatı varsa fiziksel sayım hâlâ 1.150'dir. Önceki gün açıksa yeni açılış previous_day_open verir.

**İki tıklama** · 1.140 sayılırsa fark −10'dur. count_mismatch ile beklenen, sayılan ve onay değeri döner. Onay kullanıcıya, şubeye, güne, açılış sayacına, hareket sayısına ve tutarlara bağlıdır. Arada kasa hareketi değişirse önceki onay kullanılamaz. `015_cash_count_confirmation.sql` ile kapanış kaydında farklı değerler taşınabilir. Onay anahtarı süreç içinde üretildiğinden yeniden başlatma veya farklı örneğe yönlendirme yeniden onay gerektirebilir.

**Devam** · Aynı iş gününde açma ve kapatma izinleriyle son kapanış yeniden açılabilir. `011_cash_reopening.sql` geçmiş sayımı saklar. reopenCount eski ekranın yeni kapanışı değiştirmesini önler. Başka gün için reopen_day_mismatch döner.

**Alternatifler** · PostgreSQL'de süreli bir onay kaydı kullanmak çoklu API örneklerinde ortak durum sağlar. Bunun bedeli ek yazım ve temizliktir. Noda Time ile Instant ve LocalDate ayrımını tiplere taşımak birden fazla saat dilimine geçildiğinde yararlı olabilir. Tek İstanbul takviminde TimeProvider ile gece yarısı testleri daha küçük bir değişikliktir.

## Hızlı satış, sepet ve tam iade

**Bir satışın izi** · `quick-sale.tsx` üzerinden barkod, beklenen fiyat, istek kimliği ve isteğe bağlı müşteri alınır. `SaleEndpoints.cs` tek satırlı eski biçimi de sepete dönüştürür. İki biçim aynı anda gönderilemez. Sepet 1–100 satırdır. `SaleStore.cs` barkodları sabit sırada bulur. Bulunmayan parça, satılamayan parça ve fiyat değişimi farklı sonuçlardır. Fiyat karttan tekrar okunduğu için eski bir tarayıcı tutarıyla sessizce satış yapılamaz.

**Yanıt kaybolursa** · Aynı requestId, aynı kullanıcı, müşteri, tutarlar ve satırlarla gelirse önceden yazılmış fiş replayed olarak döner. Aynı kimliğin başka içerikle kullanılması sale_conflict üretir. Yeni kimlikle denenen aynı parçayı da satılabilirlik kontrolü korur. Bu iki denetim farklı sorunları çözer.

**İade** · 1.250 TL satışta 500 TL nakit alınırsa müşteride 750 TL açık kalır. Ek tahsilat yoksa tam iadede nakit etkisi 500 TL, kapatılacak alacak 750 TL'dir. Kart ve döviz için `SalePayments.cs` kayıtlı dağılımı kullanır. Yetersiz kasa veya döviz ve eksik POS iade onayı işlemi engelleyebilir. Takas satışları altın modülünün ters kayıt yoluna ayrılır.

**Alternatifler** · MediatR ile satış ve iade komutlarını ortak doğrulama hattından geçirmek uçları sadeleştirebilir, izlenecek çağrı sayısı artar. MassTransit ve outbox, fiş veya rapor bildirimlerini başarılı satıştan sonra dağıtabilir. Stok düşümü ile tahsilatı ayrı kuyruğa taşımak arada kalan satışların telafisini gerektirir.

## Cari hesaplar, alım ve alış belgesi

**Defteri oku** · `accounts.tsx` müşteri ve tedarikçi kartını, açılışı, ekstreyi ve kaynak işlemden ödeme veya tahsilatı bir araya getirir. `AccountStore.cs` TL ve has gramı farklı birimler olarak taşır. Bir müşterinin birden çok açık satışı olabilir. Hangi borcun kapandığını yalnız toplam bakiyeden çıkaramazsın. Bu yüzden kaynak kimliği izlenir. Kalandan büyük tahsilat amount_exceeds_due ile reddedilebilir.

**İki alım yolu** · Tekil alımda ürün kartı, parça ve maliyet bağlanır. `PurchaseDocumentStore.cs` birden çok satırı önce taslakta tutar. Yeni taslak sıfır revizyonla başlar. Düzenleme yalnız aynı revizyondaki taslakta satırları yeniden kurar. Teslim, iptal ve satır iadesi ayrı eylemlerdir. Eşzamanlı değişiklik document_conflict, kullanılamayan parça piece_unavailable üretebilir. `012_purchase_documents_and_sale_baskets.sql` satış sepetini de etkiler.

**Alternatifler** · Mutabakat ve karşı hesap ihtiyacı büyürse çift taraflı defter tasarımı her birim için ayrı denge sağlayabilir. Marten ile olay geçmişinden ekstre üretmek geçmişe dönük yeniden hesaplamayı kolaylaştırabilir. Olay sürümleme, yeniden oynatma ve okuma gecikmesi eklenir. Mevcut PostgreSQL yaklaşımında önce kaynak bazlı bakiye sorgusunu ölçmek daha ucuzdur.

## Döviz, POS, taksit ve has gram kapama

**Teklif** · `split-payment.tsx` → `SalePayments.cs`. Döviz tahsilatı mağazanın alış yönünü kullanır. Kartta banka ve taksit aralığından kural seçilir. Örneğin 1.000 TL kart ve yüzde 2 komisyon için komisyon 20 TL'dir. Ödenen tutara 1.000 TL girer. Ödeme toplamı satıştan büyükse overpayment, kalan borç için müşteri veya onay eksikse credit_approval_required döner.

**Neden yeniden hesaplanıyor?** · Teklifin tutar, yöntem, kur, kaynak, taksit ve kural kimliği gibi alanlarından bir özet üretilir. Satış anındaki hesapla uyuşmazsa payment_quote_changed döner. Kullanıcının POS onayını almak haricî bankadan canlı provizyon alındığı anlamına gelmez. `CurrencyStore.cs` döviz bakiyesini ve işlemde kullanılan kuru saklar.

**Has gram** · `FineSettlementStore.cs` tedarikçinin has gram açılış borcundan önceki kapamaları düşer. Parti seçildiyse altın hareketine, seçilmediyse açık kasaya ve has gram satış kuruna gider. Kur değişirse rate_changed dönebilir. Ödeme kaydındaki birim ve gözlem zamanı sonradan değişen piyasa verisinden ayrıdır.

**Alternatifler** · Money ve FineWeight gibi ayrı değer tipleri yanlış birim toplamını derlemede önleyebilir. NodaMoney para birimleri için adaydır, has gram için ayrıca alan modeli gerekir. Bir POS SDK'sına geçilirse sağlayıcı referansı, belirsiz yanıt sorgulaması ve iade mutabakatı eklenmeli. Nakit veya kart hareketini ağ tekrarında ikinci kez oluşturmama testi önceliklidir.

## Hurda, takas ve altın kasası

**Tekliften partiye** · `GoldModels.cs` metal gram × milyem / 1.000 hesabını kullanır. 8 gram metal ve 750 milyem 6 has gram eder. Fiziksel ağırlık ayrıca saklanır. `GoldStore.cs` yapılandırılmış alış referansını ve müşteriyle anlaşılan bedeli ayrı tutar. Ayar eksikse purchase_price_unavailable, beklenti eskidiyse purchase_price_changed dönebilir.

**Takas** · Örneğin ürün 8.000 TL, anlaşma 6.500 TL ise fark 1.500 TL'dir. Pozitif fark nakit veya uygun cari yoluna, ters fark kasadan çıkışa gider. Hurda girişinden sonraki hareketler kalan has gramı azaltır. İadede eldeki parti, ürün ve kapatılacak borç tekrar kontrol edilir. Kullanılmış parti için eski fişi silmek kalan altın miktarını bozardı.

**Alternatifler** · Birim güvenli özel değer tipleri brüt, metal ve has gramı birbirinden ayırabilir. UnitsNet kütle dönüşümlerine yardımcı olabilir, saflık ve anlaşma hesabı yine uygulamaya aittir. Parti hareketleri büyüdüğünde özet bakiye tablosu okuma maliyetini azaltabilir. Her çıkışın ardından defter toplamıyla mutabakat testi eklenmeli.

## Fişler, e-Fatura ve e-Arşiv

**Üç ayrı aşama** · `ReceiptStore.cs` kaydedilmiş tutarlardan satış, tahsilat veya ödeme fişi çıkarır. `receipt-preview.tsx` baskı görünümünü kurar. `DocumentStore.cs` belge düzenleyen bilgileri, alıcı bilgilerini ve satış durumunu denetler. Gelen e-belgeyi teslim alınan alışla eşleştirirken toplam farkı incoming_total_mismatch üretebilir.

**Sağlayıcı sınırı** · `DocumentProvider.cs` içindeki FindAsync kesin yoklukta null döndürür. Sonuç bilinmiyorsa zaman aşımı ayrı ele alınır. Sentetik sağlayıcı reject-first veya timeout-after-send davranışlarını canlandırır. İkinci durumda gönderilmiş belgeyi yeniden bulmak çift üretimi engellemeye yardım eder. ApiApplication yalnız Testing ortamında açık ayarla bu sağlayıcıyı kurar. provider_disabled olasılığı vardır. Burada gerçek bir mali entegrasyonun kabulü yapılmaz.

**Alternatifler** · Tarayıcı baskısı kolay dağıtılır. Sabit sayfa geometrisi ve arşiv kopyası istenirse QuestPDF veya sunucu tarafı Playwright PDF değerlendirilebilir. Lisans koşulları, font gömme ve sunucu belleği kontrol edilmeli. Gerçek belge servisi için typed HttpClient, kalıcı iş kuyruğu ve sağlayıcı referansıyla durum sorgusu birlikte tasarlanmalı.

## Mağaza günü ve dönem raporları

**Okuma** · `store-day.tsx` kartından `report-links.ts` ile şube ve tarih taşınır. `StoreDayEndpoints.cs` aynı filtrenin birden çok gönderilmesini reddeder. `ReportRequest.cs` sales, purchases, stock, cash ve accounts seçeneklerini sınırlar. party yalnız accounts için customer veya supplier alabilir. Tarih ISO biçimindedir. Tarihsiz normal sorgu bugünü kullanır.

**Örnek** · 2024-02-15 ve monthly seçimi 1–29 Şubat aralığına genişler. custom seçiminde iki sınır da gerekir, bitiş başlangıçtan önce olamaz. Geçersiz giriş 400 invalid_report_filter döndürür. Kasa, stok ve cari raporlarının kaynak hareketlerine gitmek için `CashReport.cs`, `StockAndAccountReports.cs` ve `record-links.ts` dosyalarını birlikte oku. Kapanmış gün ile açık günün toplamlarının nereden geldiğini CashStore içinde karşılaştır.

**Alternatifler** · Önce sorgu planında şube ve tarih süzmesini ölç. PostgreSQL materialized view geçmiş ayları hızlandırabilir, son yenileme zamanını kullanıcıya göstermek gerekir. Daha yüksek hacimde ayrı okuma kopyası veya ClickHouse düşünülebilir. Güncel kasa için çoğaltma gecikmesinin kabul sınırı ve ana defterle karşılaştırma maliyeti karara dahil edilmeli.

## Emanet, tamir, sipariş ve dönüşüm

**Durum zinciri** · `WorkshopStore.cs` iş türü, mevcut durum ve eylem üçlüsünü birlikte değerlendirir. Emanet kabulden teslime gider. Tamir kabul, gönderim ve hazır aşamalarını izler. Kalan ücret varsa tahsilat yapılır, bakiye sıfırken teslim mümkündür. Siparişin tesliminde kalan tutar, iptalinde kapora iadesi ele alınır. Beklenen tutar değişmişse cash_amount_changed, yasak geçişte invalid_transition döner.

**Metal dengesi** · `ConversionStore.cs` gönderimde partinin kalan has miktarını sınar. Dönüşte her yeni parçanın metal ağırlığını kendi milyemiyle çarpar. 10 has gram gönderilmiş ve 9,8 dönmüşse 0,2 fireyle denge sağlanır. Eşitlik bozulursa gold_not_reconciled döner. Aynı veritabanı işlemi sayesinde reddedilen dönüşte yarım stok girişi kalmaması amaçlanır.

**Alternatifler** · Stateless geçiş kuralları ve görselleştirme için düşünülebilir. Mevcut switch ifadesi az durumla kolay izlenir. Temporal gibi kalıcı iş akışı araçları dış atölyeden günler sonra gelen yanıtlar ve süreli hatırlatmalar için yararlı olabilir. Yeni işçi süreci, sürüm uyumu ve mükerrer olay yönetimi gerektirir.

## Sayım, transfer ve CSV açılışı

**Sayım** · `CountStore.cs` başlangıçta satılabilir parçaları beklenen kümeye alır. Yinelenen tarama ikinci miktar yaratmaz. Biçimsiz, bilinmeyen ve başka şubedeki barkod ayrılır. Bitirme ile fark uygulama ayrı adımlardır. İnceleme sırasında sürüm değişirse count_changed, kararsız fark kaldığında count_review_required döner.

**Transfer** · `TransferStore.cs` iki şubenin aynı işletmede olduğunu ve izinleri kontrol eder. Gönderilen parça yolda iken satışa girmemeli. Teslimi hedef şube yapar. Kaynak ile hedefi karıştırmak wrong_transfer_branch, hedefte barkod çakışması barcode_conflict, uyumsuz kart product_conflict üretebilir. `StockOperationsStore.cs` ortak işlem ve yetki sınırını gösterir.

**Açılış** · `OpeningCsv.cs` ürün, parça, kasa ve cari metinlerini noktalı virgülle ayırır. Başlığı adla eşlediği için sıralama değişebilir. Ondalık virgül dönüştürülür, nokta reddedilir. Paket genelinde 200 satır sınırı ve tür/anahtar tekrarı denetimi var. `OpeningStore.cs` önizlemeyi uygulama anında tekrar hazırlar. Eşleşme değişirse preview_changed, daha önce kaydedildiyse replayed dönebilir. Hatalı örnek için `parcalar-hatali.csv` dosyasını aç.

**Alternatifler** · CsvHelper başlık ve dönüştürücüleri sınıflara taşıyabilir. Büyük içe aktarımlarda PostgreSQL COPY ile geçici tablo, ardından set tabanlı doğrulama kullanılabilir. Hataların orijinal dosya ve satıra geri bağlanması korunmalı. Çevrimdışı sayım için IndexedDB taramaları kuyruklayabilir, yeniden bağlantıda sürüm ve çift tarama sorunları ayrıca çözülmeli.

## Testler, pilot ve sürekli doğrulama

**Hangi soruyu hangi katmana sorarsın?** · Yuvarlama ve zaman sınırları için `PriceUnitTests.cs`, HTTP sözleşmesi için `PriceApiTests.cs`, gerçek PostgreSQL rolleri ve kilitler için `postgres_pricing.py`, ağ kesildiğinde DOM'daki tutar için `price_screens.mjs` dosyasını aç. Her özellikte ilişkili test dosyaları ayrıca listelenir. Dosyanın varlığı o testin bu sürümde geçtiğini göstermez.

**Koşum** · `verify.py` yerel ve CI adımlarını toplar. `verify.yml` sürümleri ve PostgreSQL araçlarını hazırlar, normal koşuyu ve istenirse kontrollü hatayı çalıştırır, kanıt yükler. `TrxReport.cs` test sonuçlarını taşır. `rehearse.py` ve `terminals.mjs` pilotta birden fazla terminal ve veri geri yükleme davranışını ele alır. `local_ports.py` yerel dinleyicileri denetlediği ve süreçleri durdurabildiği için okuma amacıyla çalıştırılması gerekmez.

**Alternatifler** · xUnit ile parametreli durumlar test gezgininde keşfedilebilir. Özel TRX kimliklerini ve başarısızlık kanıtlarını taşımak gerekir. Testcontainers for .NET yerel araç kurulumunu azaltabilir, kapsayıcı motoru gerektirir. Playwright Test paralel işçiler ve iz dosyaları sağlayabilir. Her işçiye ayrı veritabanı veya şube verilmezse kasa ve sayım testleri birbirini etkileyebilir.

