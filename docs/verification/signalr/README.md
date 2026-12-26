# TV ve vitrin fiyatlarında REST ve SignalR

**Karar** · İlk fiyat ve bağlantı sorunu sonrası telafi REST üzerinden yapılır. Değişiklik olduğunda SignalR şubedeki tüm ekranlara aynı kamu fiyat listesini yollar. Satış, ödeme, kasa, yönetim ve ürün görselleri kendi REST sözleşmelerini kullanmaya devam eder.

500 istemcili ölçümde 1.500 güncellemenin tamamı doğru teslim edildi. Gecikmenin 95. yüzdelik değeri 4.754 ms'den 109 ms'ye indi. Hibrit koşuda ölçülen en yüksek API belleği 15,6 MiB arttı. **Bu ölçüm fiyatın veritabanında yayımlanmasından sonraki dağıtımı kapsar.** Kaynağın varsayılan 45 saniyelik okuma aralığı aynı kaldı.

[İşlevler ve hata davranışı](#işlevler-ve-hata-davranışı) · [Koşu kayıtları](#koşu-kayıtları) · [Çevrimdışı kod atlası](../../kod-atlasi/index.html#c6)

## Karşılaştırma

| İstemci × süre | Yol | Doğru teslim | p50 / p95 / en yüksek (ms) | GET / SignalR mesajı | TCP bayt | API CPU (ms / tek çekirdek %) | Tepe RSS (MiB) |
|---|---|---:|---:|---:|---:|---:|---:|
| 10 × 20 sn | REST | 30 | 2348 / 4646 / 4848 | 40 / 0 | 178.716 | 1327 / 6,64 | 146,8 |
| 10 × 20 sn | Hibrit | 30 | 66 / 71 / 72 | 0 / 30 | 127.260 | 873 / 4,37 | 147,9 |
| 100 × 20 sn | REST | 300 | 2476 / 4726 / 4977 | 400 / 0 | 1.787.143 | 2260 / 11,30 | 151,5 |
| 100 × 20 sn | Hibrit | 300 | 67 / 79 / 80 | 0 / 300 | 1.272.600 | 957 / 4,78 | 156,4 |
| 500 × 20 sn | REST | 1500 | 2508 / 4754 / 5006 | 2000 / 0 | 8.934.500 | 5521 / 27,60 | 152,3 |
| 500 × 20 sn | Hibrit | 1500 | 93 / 109 / 112 | 0 / 1500 | 6.363.000 | 1289 / 6,45 | 167,9 |
| 100 × 45 sn | REST | 100 | 2474 / 4723 / 4974 | 900 / 0 | 4.021.095 | 3846 / 8,55 | 152,1 |
| 100 × 45 sn | Hibrit | 100 | 86 / 89 / 90 | 100 / 100 | 877.695 | 1770 / 3,93 | 162,2 |

- **20 saniye** içinde 0,9, 7,2 ve 13,6. saniyelerde fiyat değişti. 500 istemcide hibrit akışın p95 gecikmesi %97,7, veri trafiği %28,8 azaldı. REST sorguları beş saniyelik aralığa eşit dağıtıldı. Hibrit kontrol sorgusu 30. saniyede olduğu için bu pencerede görünmüyor.
- **45 saniye** içinde 12,4. saniyede tek değişiklik yapıldı. 100 istemciyle 900 GET yerine 100 GET ve 100 fiyat mesajı ölçüldü. Trafik %78,2 azaldı. Daha sık değişen fiyatlar daha fazla mesaj üretir.
- **Tarayıcı** denemesinde Chromium ile TV ve vitrinin ikisi de ikinci sürümü 76 ms içinde gösterdi. WebSocket engelliyken REST aralığı 4.996 ms oldu. Tarayıcı bağlantısı kesilince v3 REST, v4 SignalR ile ulaştı. PostgreSQL dinleyicisi tek başına kesilince v5 REST, v6 SignalR ile geldi. Kontrol okuması 30.001 ms sonra yapıldı. Bekletilen v6 yanıtı v7'deki 5.660 TL'yi değiştirmedi. Manuel fiyat dolunca otomatik fiyat yeniden göründü. [Tarayıcı kanıtı](SR-BROWSER-4.json)
- **Yöntem** · Kestrel, geçici PostgreSQL, 16 bağlantılı uygulama havuzu, aynı şube ve 14 satırlık sentetik v2 yanıtı kullanıldı. Has gram satış fiyatı başlangıçta 5.050 TL idi. Yük istemcileri ilk bağlantıları 20'li gruplarla açtı. Her biri bir başlangıç okuması yaptı. Bu trafik ve ilk bağlantı kurulumu tabloda hariç tutuldu. JSON kayıtlarında `setupBytes` ve `setupGets` mevcut. Gerçek ekran açılırken ilk GET ve abonelik sonrasında eşitleme GET'i olmak üzere iki okuma gözlendi.
- **Ölçüm sınırı** · Yük testlerinde aynı makinede .NET yazımının dönüş zamanı ile Node istemcisinin doğru sürümü ilk kez ayrıştırması arasındaki fark 1 ms çözünürlükle ölçüldü. p95 sıralı ölçümlerin en az %95'ini kapsayan en küçük değerdir. API CPU süresi süreç işlemci sayacından, RSS yaklaşık saniyelik örneklerden gelir. PostgreSQL, istemci ve Next.js bu iki ölçüme dahil değildir. Trafik istemci soketlerindeki çift yönlü baytları, HTTP başlıklarını ve WebSocket çerçevelerini kapsar. TCP/IP paket başlıkları, TLS ve ağ geçidi yoktur. REST istemcileri ortak HTTP bağlantı havuzu, hibrit istemciler ayrı WebSocket kullanır.
- **Sınırlar** · Her yük ve yöntem için bir kısa koşu yapıldı. Kalıcı kapasite, çoklu sunucu, gerçek cihaz ağı, uzaktaki ters vekil ve sağlayıcı performansı sınanmadı. 500 istemci testi Node ile yapıldı. Tarayıcı testi ayrı bir doğrulamadır. Açılış maliyeti, sık kopmalar ve kontrol sorguları birlikte değerlendirilmelidir.

## Çalışma ve dağıtım

1. `/tv` veya `/vitrin` açılırken Next.js üzerinden `GET /api/v2/public/stores/{slug}/prices` çağrılır. Ekran ayrıca WebSocket ile `/hubs/prices` adresine bağlanır ve `Subscribe(slug)` çağırır. Kamuya açık bir şube adı seçilebilir. Gruplama, özel verilere erişim yetkisi vermez. Bir bağlantı yalnız bir şubeye katılır.
2. Makas, kur, yönlü fiyat, manuel fiyat veya yayın seçimi yazan süreç aynı işlemde `pg_notify` çağırır. PostgreSQL başarılı işlem sonrasında sadece şube adresini iletir. Her API örneği 60 ms boyunca biriken bildirimleri şube başına birleştirir ve kendi istemcilerine `Prices` ile tek bir kamu görüntüsü yollar. İçerik `serverTime` ve `prices` alanlarıyla sınırlıdır. Aynı zamanlı tekrar ve sürüm çakışması yeni mesaj üretmez.
3. Abonelikte ve dönüşte REST ile eşitleme yapılır. Etkin bağlantıda 30 saniyede bir kontrol sürer. WebSocket veya bildirim dinleyicisi hazır değilse beş saniyelik sorgu kullanılır. REST de kesilirse otomatik fiyat süresi sonunda `STALE` olur. Manuel tutar süresi bitince gizlenir. Yeni otomatik fiyat için tekrar okunur.
4. Bildirimler kalıcı değildir. Birleştirme, kesinti veya uygulama dışı SQL yazımında ara sürümler atlanabilir. Son durum REST ile düzelir. Her değişikliğin saklanması gereken işlem geçmişi için bu yayın kullanılmaz. Böyle bir gereksinimde kalıcı olay tablosu ve tüketici takibi düşünülebilir.

**Kurulum** · Yeni veritabanı geçişi yok. Her API örneği için havuz dışında bir sürekli PostgreSQL oturumu gerekir. LISTEN için oturum boyunca aynı sunucu bağlantısı korunmalı. NOTIFY hatası kendi fiyat yazımını da geri alabilir. Uzak TV'lerde aynı kökendeki `/hubs/prices` yolunu WebSocket yükseltmesiyle API'ye aktar veya `PRICE_HUB_URL` değerini tarayıcıdan erişilen HTTPS adresine ayarla. Bu değer tarayıcıya gider, sır içermemeli. Yerel tarayıcı ve yerel API doğrudan bağlanabilir. Yalnız REST için web'de `PRICE_HUB_URL=off`, API ve fiyat yazıcılarında `PriceStream__Enabled=false` ayarla ve ilgili süreçleri yeniden başlat.

**Çalışan mağaza** · Testler mevcut panelin web derlemesinden ayrı yürütüldü. Planlı geçişte [ana dizindeki derleme adımlarını](../../../README.md#ana-veritabanıyla-paneli-açma) kullan. Web bağımlılığı değiştiği için web derlemesinden önce `npm --prefix src/web ci` gerekir. Derlemede mevcut `Microsoft.Bcl.Cryptography 10.0.2` için [NU1903 uyarısı](https://github.com/advisories/GHSA-jhxf-6qff-p2jg) ve güvenlik verisi erişimi için NU1900 görüldü. Bu değişiklik .NET paketlerini yükseltmiyor.

## Tekrar çalıştırma

Temiz bir çalışma kopyasında .NET 10, Node 22, npm, Python 3.9+, PostgreSQL 18 komutları ve Playwright Chromium gereklidir. Canlı panel açıkken kullandığı web derlemesinin üzerine yazma. Bu koşuda Next.js üretim derlemesi için `src/web` altındaki app, lib, public, node_modules, tsconfig.json ve iki package dosyası `artifacts/signalr/web` altına kopyalandı. `PRICE_BENCH_WEB` verilmezse koşucu `src/web` kullanır.

```sh
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release
npm --prefix src/web ci
npm --prefix src/web run build
for mode in rest hybrid
do
  for count in 10 100 500
  do
    python3 -B tests/signalr/run.py "$mode" "$count" 20
  done
  python3 -B tests/signalr/run.py "$mode" 100 45
done
for scenario in isolation changes reconnect browser
do
  python3 -B tests/signalr/run.py "$scenario"
done
```

## İşlevler ve hata davranışı

| Kaynak ve işlev | Girdi ve çıktı | Hata veya sınır | İlgili test |
|---|---|---|---|
| [ApiApplication.Build](../../../src/api/ApiApplication.cs) | PostgreSQL ayarı ve `PriceStream:Enabled` ile hub ve tek dinleyici kaydeder | Depo yoksa, kapalıysa veya bellek içi demo kullanılıyorsa hub açılmaz | SR-BUILD, SR-REST, SR-HYBRID |
| [MarketHub.Subscribe](../../../src/api/Pricing/MarketStream.cs) | Şube adresini doğrular, gruba ekler ve dinleyicinin hazır olup olmadığını döndürür | Boş, 512 karakteri aşan, bilinmeyen veya ikinci abonelikte `invalid_store` | SR-ISOLATION |
| [CommitMarketAsync](../../../src/api/Pricing/MarketStream.cs) ve [makas ve kur yazımı](../../../src/api/Pricing/PostgresPriceStore.cs) | İşlem, şube, değişim bilgisi ve iptal işaretinden bildirimli commit üretir | Değişiklik yoksa bildirim atlanır. Hata çağırana döner, tamamlanmayan işlem yayınlanmaz | SR-CHANGES, DB-05, WEB-02 |
| [WriteQuoteAsync, PublishDirectionalRatesAsync, SetSelectionAsync ve SetManualPriceAsync](../../../src/api/Pricing/PostgresMarketStore.cs) | Zaman ve fiyatla etkilenen satır varlığını belirler. Seçim ve manuel yazım sürüm döndürür | Eski veya aynı gözlem güncellenmez, sürüm yarışı tek kazanan bırakır | SR-CHANGES, R09-RACE |
| [MarketListener.ExecuteAsync](../../../src/api/Pricing/MarketStream.cs) | PostgreSQL bildirimlerini alır, ilgili gruba `Prices` ve bağlantılara `StreamState` yollar | Kayıp bağlantıda hazır durumunu kaldırır, 3 sn sonra tekrar dener. İptalde durur | SR-BROWSER, SR-ISOLATION |
| [publicHub ve PricePage](../../../src/web/app/%5Bscreen%5D/%5B%5B...store%5D%5D/page.tsx), [PriceDisplay](../../../src/web/app/price-display/price-display.tsx) | Ayar, ekran ve şubeden yayın adresini ve ekrana gidecek fiyatları seçer | `off` ile yalnız REST, geçersiz ekran 404. Ağdaki TV için yerel API adresi yerine aynı köken yolu seçilir | WEB-01, WEB-02, SR-BROWSER |
| [connectMarket, start ve subscribe](../../../src/web/app/price-display/market-connection.ts) | Adres, şube ve geri çağrılardan abonelik oluşturur, temizleme işlevi döndürür | Başarısız abonelikte bağlantıyı durdurur. Kurulum hatasında kısa REST zamanlayıcısı sürer | SR-BROWSER |
| [offline ve retryLater](../../../src/web/app/price-display/market-connection.ts) | Bağlantı olayından çevrimdışı durum ve en çok bir yeniden deneme zamanlayıcısı üretir | Otomatik denemeler 700, 1.500 ve 3.000 ms sonra. Kapanışta 30 sn bekler. Bileşen kaldırıldığında iptal edilir | SR-RECONNECT, SR-BROWSER |
| [useMarketPrices, refresh, receive ve accept](../../../src/web/app/price-display/use-market-prices.ts) | GET veya yayın verisinden doğrulanmış fiyatlar, okuma durumu ve zaman sınırı oluşturur. En yakın manuel bitişte tekrar okur | Eski yanıtı eler, bozuk yayında REST çağırır, okuma hatasında son veriyi yaşlandırır. Özel okumalar SignalR açmaz | SR-BROWSER, WEB-04, R09-EXPIRY |
| [run](../../../tests/signalr/run.py), [Main](../../../tests/PriceTestRunner.cs), [PriceBenchmark.RunAsync](../../../tests/signalr/PriceBenchmark.cs) | Mod, sayı ve süreden geçici küme ile API açar. Standart akışlarla yayın, bağlantı kesme ve ölçüm komutlarını yönetir | Geçersiz mod veya eksik test soketi engellenir. Süre sınırı ve küme temizliği vardır | SR-BUILD, SR-BROWSER, tüm SR yükleri |
| [command, request, publish, read ve sell](../../../tests/signalr/client.mjs) | Sıralı test komutları, tutar ve şube için yayın sonucu veya HTTP satış satırı döndürür | Beklenmeyen kapanış, hatalı HTTP ve 12 sn okuma aşımı koşuyu durdurur | SR-REST, SR-HYBRID |
| [connect, MeasuredSocket, bytes, until](../../../tests/signalr/client.mjs) | Şube bağlantısını açar, kontrollü koparma ve toplam bayt sayacı sağlar | Abonelik veya bekleme başarısızlığı testi düşürür | SR-RECONNECT, SR-ISOLATION |
| [isolation, verifyChanges, change, reconnect](../../../tests/signalr/client.mjs) | İki şube, güncelleme komutları ve kesinti üzerinden beklenen mesajları doğrular | Fazladan mesaj, şube karışması, REST farkı veya yanlış sürümde hata verir | SR-ISOLATION, SR-CHANGES, SR-RECONNECT |
| [load, accept, at, sample ve stats](../../../tests/signalr/client.mjs) | İstemci sayısı, süre, sürüm ve örneklerden dağılım ve kaynak sayaçlarını JSON olarak verir | Eksik sürüm, hatalı fiyat, mesaj sayısı farkı veya 6 sn ve üzeri gecikme koşuyu düşürür | SR-REST, SR-HYBRID |
| [verify, wait ve show](../../../tests/signalr/browser.mjs), [web_server ve run_case](../../../tests/e2e/run_price_screens.py) | API ve Next.js derlemesinden Chromium sayfaları açar, DOM sürüm ve tutarlarını kontrol eder | Beklenen görünüm gelmezse zaman aşımı. WEB-01 ve eski HTTP testi özellikle yalnız REST ile yürür | SR-BROWSER, WEB-01, WEB-02, WEB-04 |
| [commerce içindeki snapshot](../../../tests/integration/postgres_market.py) | Beklenen güncel alış fiyatını ayrıca kontrol eder. Geçmiş özetini döndürür | Canlı öneri yanlışsa veya herhangi bir fiş ve stok geçmişi farklıysa hata verir | R09-COMMERCE |
| [declared_files, sources ve role](../../kod-atlasi/uret.py), [kapsam kontrolü](../../kod-atlasi/dogrula.py) | Katalogdaki açık kaynak yollarını izlenen kaynaklarla birleştirir, dosya açıklamasını seçer | Tanımsız dosyada üretim, eksik notta doğrulama durur | SR-ATLAS, SR-ATLAS-CHECK, SR-ATLAS-UI |

## Koşu kayıtları

Her kanıt dosyasında tam komut, ortam, başlangıç, temel commit, `src`, `db` ve `tests` kaynaklarının SHA-256 özeti, gerçek çıkış kodu, toplam süre, beklenen ve gözlenen sonuç bulunur. Numarası en büyük deneme son durumdur. Masaüstü ve mobil atlas testleri ile ürün koşuları ayrı tutulmuştur.

İki başarısız denemenin nedeni test beklentileriydi. R09-COMMERCE ilk denemede değişmesi gereken güncel alış önerisini de geçmiş kayıtlarla karşılaştırdı. Düzeltilmiş test önerinin 800,00 TL'den 7.000,01 TL'ye geçmesini ve fişlerin sabit kalmasını ayrı ayrı doğruladı. SR-BROWSER üçüncü denemede 5.600 × 1,01 için yanlış tutar bekledi. 5.656 TL'nin bir sonraki 5 TL katı 5.660 TL'dir. İlk hata tarayıcı kapanışı sırasında bekleyen olayla maskelendi. Dördüncü denemede doğru fiyat ve geciken yanıt sırası doğrulandı.

| Test ve deneme | Durum | Beklenen | Gözlenen | Çıkış | Süre (sn) | Kayıt |
|---|---|---|---|---:|---:|---|
| `DB-05` #1 | Geçti | Hata halinde kural ve yayın geri alınır, denetim sayısı korunur. | Yazım geri alındı, 5100.00 v2 korundu. Tekrar v3 yazıldı. | 0 | 3,033 | [JSON](DB-05-1.json) |
| `R09-COMMERCE` #1 | Kaldı | Fiyat değişimleri tamamlanmış satış, hurda ve takası değiştirmez. | Yalnız güncel alış önerisi değişti. | 1 | 2,021 | [JSON](R09-COMMERCE-1.json) |
| `R09-COMMERCE` #2 | Geçti | Güncel alış önerisi 800.00'dan 7000.01'e geçer. Önceki satış, hurda, takas ve stok kayıtları aynı kalır. | Öneri 7000.01 oldu, kayıtlar değişmedi. | 0 | 2,001 | [JSON](R09-COMMERCE-2.json) |
| `R09-EXPIRY[auto]` #1 | Geçti | Manuel sürenin sonunda otomatik fiyat geri gelir. | 5222.50 sonrasında 5050.00 geri döndü. | 0 | 4,146 | [JSON](R09-EXPIRY%5Bauto%5D-1.json) |
| `R09-RACE` #1 | Geçti | Eşzamanlı manuel yazımda bir 200, bir 409 ve tek denetim kaydı. | 200 ve 409, tek sürüm. | 0 | 2,138 | [JSON](R09-RACE-1.json) |
| `SR-ATLAS` #1 | Geçti | Hibrit akışın 6 yeni dosyası ve güncel kaynaklarla atlas üretilir. | 271 dosya ve 35.945 satır üretildi. | 0 | 0,538 | [JSON](SR-ATLAS-1.json) |
| `SR-ATLAS-CHECK` #1 | Geçti | Kaynak, satır açıklamaları, bildirimler, bölüm ve HTTP bağlantıları eşleşir. | 35.945 not, 2.009 bildirim, 92 HTTP yolu. | 0 | 0,140 | [JSON](SR-ATLAS-CHECK-1.json) |
| `SR-ATLAS-UI[1366x900]` #1 | Geçti | Chromium 1366×900 görünümünde SignalR bölümü, arama, dosya satırları ve bağlantılar yatay taşma olmadan açılır. | 18 bölüm, arama ve satırlar geçerli. Taşma yok. | 0 | 0,777 | [JSON](SR-ATLAS-UI%5B1366x900%5D-1.json) |
| `SR-ATLAS-UI[390x900]` #1 | Geçti | Chromium 390×900 görünümünde SignalR bölümü, arama, dosya satırları ve bağlantılar yatay taşma olmadan açılır. | 18 bölüm, arama ve satırlar geçerli. Taşma yok. | 0 | 0,849 | [JSON](SR-ATLAS-UI%5B390x900%5D-1.json) |
| `SR-BROWSER` #1 | Geçti | TV ve vitrin REST ile açılır, SignalR ile güncellenir. Kesinti, geri dönüş ve manuel süre sonu doğru çalışır. | 77 ms, yedek 4993 ms, v3 REST, v4 SignalR. | 0 | 11,437 | [JSON](SR-BROWSER-1.json) |
| `SR-BROWSER` #2 | Geçti | TV ve vitrin REST ile açılır. WebSocket ve PostgreSQL LISTEN ayrı kesintilerinde REST telafi eder, ardından SignalR sürer. Manuel süre bitince otomatik fiyat döner. | 76 ms, yedek 4996 ms, LISTEN dönüşü v5 ve v6 doğru. | 0 | 14,052 | [JSON](SR-BROWSER-2.json) |
| `SR-BROWSER` #3 | Kaldı | TV ve vitrin REST ile açılır. WebSocket veya LISTEN kesilince REST telafi eder, SignalR geri gelir. Manuel fiyat sona erer. Sağlıklı bağlantıda 30 sn kontrolünden gelen eski v6 HTTP yanıtı SignalR v7’yi geri alamaz. | v7 hatalı beklenti, bekleyen olayda sayfa kapandı. | 1 | 98,483 | [JSON](SR-BROWSER-3.json) |
| `SR-BROWSER` #4 | Geçti | WebSocket ve LISTEN kopmaları, manuel süre sonu, 5 sn yedek ve 30 sn kontrol çalışır. v6 HTTP sonrası v7 tutarı 5660.00 kalır. | 76 ms, 4996 ve 30001 ms aralıklar. v7 korundu. | 0 | 74,209 | [JSON](SR-BROWSER-4.json) |
| `SR-BUILD` #1 | Geçti | API ve fiyat test hostu Release olarak derlenir. | Derlendi. NU1900 ve NU1903 uyarıları var. | 0 | 42,878 | [JSON](SR-BUILD-1.json) |
| `SR-BUILD` #2 | Geçti | Genişletilmiş test hostu ve API Release derlemesi tamamlanır. | Derlendi. NU1900 ve NU1903 uyarıları var. | 0 | 21,711 | [JSON](SR-BUILD-2.json) |
| `SR-BUILD` #3 | Geçti | API ve yalnız test kümesindeki dinleyiciyi kesebilen test sunucusu derlenir. | Derlendi. NU1900 ve NU1903 uyarıları var. | 0 | 21,362 | [JSON](SR-BUILD-3.json) |
| `SR-CHANGES` #1 | Geçti | Makas, manuel fiyat, USD ve seçim SignalR ile REST eşleşir. Çakışma ve yinelenen gözlem ileti üretmez. | Dört değişim aynı, çakışma ve tekrar sessiz. | 0 | 2,702 | [JSON](SR-CHANGES-1.json) |
| `SR-DIFF` #1 | Geçti | İzlenen dosyalarda Git boşluk veya çakışma hatası bulmaz. | Tanı yok. | 0 | 0,026 | [JSON](SR-DIFF-1.json) |
| `SR-HYBRID[100x20s]` #1 | Geçti | Tüm istemciler her sürümü doğru tutarla 6 saniyeden önce alır. GET ve ileti sayıları takvimle eşleşir. | 300 doğru teslim, p95 79 ms. GET 0, mesaj 300. | 0 | 22,332 | [JSON](SR-HYBRID%5B100x20s%5D-1.json) |
| `SR-HYBRID[100x45s]` #1 | Geçti | Tüm istemciler her sürümü doğru tutarla 6 saniyeden önce alır. GET ve ileti sayıları takvimle eşleşir. | 100 doğru teslim, p95 89 ms. GET 100, mesaj 100. | 0 | 47,428 | [JSON](SR-HYBRID%5B100x45s%5D-1.json) |
| `SR-HYBRID[10x20s]` #1 | Geçti | Tüm istemciler her sürümü doğru tutarla 6 saniyeden önce alır. GET ve ileti sayıları takvimle eşleşir. | 30 doğru teslim, p95 71 ms. GET 0, mesaj 30. | 0 | 22,366 | [JSON](SR-HYBRID%5B10x20s%5D-1.json) |
| `SR-HYBRID[500x20s]` #1 | Geçti | Tüm istemciler her sürümü doğru tutarla 6 saniyeden önce alır. GET ve ileti sayıları takvimle eşleşir. | 1500 doğru teslim, p95 109 ms. GET 0, mesaj 1500. | 0 | 22,601 | [JSON](SR-HYBRID%5B500x20s%5D-1.json) |
| `SR-ISOLATION` #1 | Geçti | İki şube yalnız kendi kamu fiyatlarını alır. Bilinmeyen ve ikinci abonelik reddedilir. | 5155.00 ve 6325.00 ayrı gruplarda, iki geçersiz istek reddedildi. | 0 | 2,538 | [JSON](SR-ISOLATION-1.json) |
| `SR-RECONNECT` #1 | Geçti | WebSocket kesintisinde kaçırılan sürüm REST ile alınır. Sonraki sürüm SignalR ile gelir. | v3 REST 720 ms, v4 SignalR. | 0 | 2,857 | [JSON](SR-RECONNECT-1.json) |
| `SR-REPORT` #1 | Geçti | Rapordaki tüm yerel bağlantılar, koşu kanıtları ve sekiz gecikme satırı kaynaklarıyla eşleşir. | Rapor, bağlantılar ve ölçüm kayıtları doğrulandı. | 0 | 0,025 | [JSON](SR-REPORT-1.json) |
| `SR-REST[100x20s]` #1 | Geçti | Tüm istemciler her sürümü doğru tutarla 6 saniyeden önce alır. GET ve ileti sayıları takvimle eşleşir. | 300 doğru teslim, p95 4726 ms. GET 400, mesaj 0. | 0 | 22,462 | [JSON](SR-REST%5B100x20s%5D-1.json) |
| `SR-REST[100x45s]` #1 | Geçti | Tüm istemciler her sürümü doğru tutarla 6 saniyeden önce alır. GET ve ileti sayıları takvimle eşleşir. | 100 doğru teslim, p95 4723 ms. GET 900, mesaj 0. | 0 | 47,685 | [JSON](SR-REST%5B100x45s%5D-1.json) |
| `SR-REST[10x20s]` #1 | Geçti | Tüm istemciler her sürümü doğru tutarla 6 saniyeden önce alır. GET ve ileti sayıları takvimle eşleşir. | 30 doğru teslim, p95 4646 ms. GET 40, mesaj 0. | 0 | 22,308 | [JSON](SR-REST%5B10x20s%5D-1.json) |
| `SR-REST[500x20s]` #1 | Geçti | Tüm istemciler her sürümü doğru tutarla 6 saniyeden önce alır. GET ve ileti sayıları takvimle eşleşir. | 1500 doğru teslim, p95 4754 ms. GET 2000, mesaj 0. | 0 | 22,528 | [JSON](SR-REST%5B500x20s%5D-1.json) |
| `SR-WEB-BUILD` #1 | Geçti | İzole web kopyası Next.js üretim derlemesi ve TypeScript denetimini tamamlar. | Üretim derlemesi tamamlandı. | 0 | 6,024 | [JSON](SR-WEB-BUILD-1.json) |
| `SR-WEB-BUILD` #2 | Geçti | Yerel ve ağdaki ekranlar için güncel Next.js üretim derlemesi ve tür kontrolü geçer. | Üretim derlemesi tamamlandı. | 0 | 2,758 | [JSON](SR-WEB-BUILD-2.json) |
| `WEB-01` #1 | Geçti | İki ekran REST modunda 5050.00 v1 ve yaklaşık 5 s aralık gösterir. | 5000,0 ve 5000,6 ms, iki ekran 5050.00 v1. | 0 | 7,634 | [JSON](WEB-01-1.json) |
| `WEB-02` #1 | Geçti | TV ve vitrin CLI makas değişikliğini 10 s içinde 5100.00 v2 olarak gösterir. | Vitrin 444,8 ms ve TV 448,3 ms, tutar 5100.00. | 0 | 3,471 | [JSON](WEB-02-1.json) |
| `WEB-04[older-http]` #1 | Geçti | Gecikmiş v1 HTTP yanıtı v2’yi geri almaz. | İki ekranda v2 kaldı. | 0 | 17,597 | [JSON](WEB-04%5Bolder-http%5D-1.json) |
| `WEB-04[reconnect]` #1 | Geçti | Ağ kesilince fiyat korunur, dönüşte yeni sürüm alınır. | 6060.00 v2, TV 18,2 ms ve vitrin 19,7 ms. | 0 | 14,196 | [JSON](WEB-04%5Breconnect%5D-1.json) |
