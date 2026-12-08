# 09 · Canlı kur ve çok kalemli TV/vitrin

09’un teslimatı kur yönetimi ve kamu yayınıdır. Döviz alım-satımı ve karma ödeme 10’un kapsamındadır. [Fiyat sözleşmesi](../adr/0002-fiyat-sozlesmesi.md) · [Kur yaşı](../adr/0003-kur-yasi.md) · [Çok kalemli yayın kararı](../adr/0006-cok-kalemli-kur.md) · [08 kabul kaydı](panel-08.md)

## İşlevler ve hata davranışı

| İşlev | Girdi | Çıktı ve hata davranışı | İlgili test |
| --- | --- | --- | --- |
| [GoldAPI işçisi](../../src/api/Pricing/GoldApiFeed.cs) · [Kur deposu](../../src/api/Pricing/PostgresMarketStore.cs) | Şube ve işletme kimliği, API anahtarı, toplam istek bütçesi, sağlayıcı çifti, UTC zaman, birim ve yönlü tutar. | Son güvenilir tutar ve kaynak saati şubede saklanır. Gecikmiş ilk gözlem STALE. Yinelenen/eski veya yanlış yön ve birim mevcut sürümü ilerletmez. Başarısız bir çiftin yayını kaynak zamanıyla yaşlanır ve başka çiftler güncellenmeye devam eder. | `R09-FEED[*]`, `WEB-GOLD[*]` |
| [Ziynet dönüşümü](../../src/api/Pricing/MarketPrices.cs) | Çeyrek/yarım/tam ağırlığı, milyem, onaylı TL/adet iskonto ve prim, aynı yönün otomatik has gram fiyatı. | İki ondalıklı TL/adet ve dayanak UTC zaman. Eksik kural veya hesaplanabilir tutar yoksa UNAVAILABLE ve önkoşul. | `R09-FEED[fresh]`, `R09-ISOLATION` |
| [Manuel fiyat](../../src/api/Pricing/MarketEndpoints.cs) · [Denetim ve RLS](../../db/migrations/008_market_prices.sql) · [Panel formu](../../src/web/app/panel/fiyatlar/market-management.tsx) | Üyelik ve mevcut fiyat yönetme izni, şube, sembol, yön, birim, pozitif tutar, gerekçe, saniye cinsinden geçerlilik ve beklenen sürüm. | 200 ile yeni sürüm ve tek kalıcı denetim satırı. 400 geçersiz girdi, 401 oturum yok, 404 yetki/şube yok, 409 eski sürüm, 503 veritabanı erişilemiyor. Süre sonrasında taze otomatik tutara dönülür. Taze tutar yoksa UNAVAILABLE. | `R09-INPUT[*]`, `R09-EXPIRY[*]`, `R09-RACE`, `R09-ISOLATION`, `PANEL-MARKET[*]` |
| [Şube yayın seçimi ve özel fiyat listesi](../../src/api/Pricing/PostgresMarketStore.cs) · [Panel geçidi](<../../src/web/app/api/panel/branches/[branchId]/market-prices/[[...resource]]/route.ts>) | Doğrulanmış oturum ve şube. Seçim yazımında yetki, benzersiz semboller ve beklenen seçim sürümü. | 200 ve özel listedeki tüm yönler, kamu kalemleri ve düzenleme sürümleri. Seçim yalnız ilgili şubenin v2 yayınını etkiler. 400 geçersiz girdi, 401 oturum yok, 404 yetki/şube yok, 409 eski sürüm, 503 depo kesintisi. | `R09-ISOLATION`, `P03-BRANCHES`, `PANEL-MARKET[*]` |
| [V2 kamu uç noktası](../../src/api/Pricing/MarketEndpoints.cs) · [Ortak TV/vitrin](../../src/web/app/price-display/price-display.tsx) · [Güncellik sayacı](../../src/web/app/price-display/use-market-prices.ts) | Şube slug’ı ve o şubenin yayın seçimi. | 200 ile seçili kalemlerin iki yönü, kaynak ve UTC saat. Bilinmeyen slug 404, depo erişimi 503. Ağ kesilince gözlem eskir, manuel süre dolunca tutar kalkar ve bağlantı geri geldiğinde hemen yeniden okunur. V1 mevcut tek XAU satış JSON’unu sunmaya devam eder. | `R09-MIGRATION[existing]`, `R09-ISOLATION`, `API-02[postgres]`, `WEB-01–05`, `PANEL-MARKET[*]` |
| [Tamamlanmış ticari işlemler](../../tests/integration/postgres_market.py) | Kaydedilmiş satış, hurda ve takastan sonra otomatik ve iki yönlü manuel has gram fiyat güncellemesi. | Satış, hurda alımının anlaşılan bedeli ve takas kaynak kayıtları aynı kalır. | `R09-COMMERCE`, `G08-*`, `S06-*`, `PANEL-SALE[*]`, `PANEL-GOLD-*` |

## Kontrollü doğrulama

**171 regresyon kontrolünün son durumu Geçti.** Tam koşu 169 Geçti ve iki Kaldı ile çıkış 1 döndürdü. Ticari kayıt örneğinde satış ayrıntısı yönetici oturumuyla okundu. Chrome’da geciktirilen HTTP yanıtını saptayan seçici işaretli yanıtla doğrulandı. İki örnek son kaynaklarla yeniden çalıştırıldı ve Geçti. Önceki sandbox, migration kataloğu, form etiketi ve test verisi denemeleri ayrı tutuldu. [Beklenti, gözlem ve tüm koşu kayıtları](../../artifacts/panel-09/kosular.md) · [Tam regresyon](../../artifacts/panel-09/full-attempt-3/index.json) · [Son hedefli koşu](../../artifacts/panel-09/delivery-attempt-1/index.json)

| Kimlik | Son gözlem |
| --- | --- |
| `R09-FEED[fresh]` ve `R09-FEED[delayed]` | Taze yönler FRESH, 110 saniyelik ilk veri STALE. Ziynet dönüşümü ve üst/alt kuruş kuralları tüm üç ürün için doğrulandı. |
| `R09-FEED[duplicate]` ve `R09-FEED[older]` | Değişen tutarla gelen aynı/eski zamanlı teslim, ilk tutar ve sürümü korudu. |
| `R09-FEED[wrong-unit]`, `R09-FEED[wrong-pair]` ve `R09-FEED[crossed]` | Gümüşte gram etiketli ons yanıtı, USD’de ters parite ve alışın satıştan yüksek olduğu yanıt ilgili yayını üretmedi. Diğer çiftler FRESH kaldı. |
| `R09-FEED[outage]`, `R09-FEED[reconnect]` ve `R09-FEED[budget]` | Gümüş 503 iken has gram 4.900,00/5.050,00, USD 34,10/34,30 ve EUR 36,75/36,95 FRESH. Gümüş geri gelince 55,00/56,00 FRESH. Dört çift toplam beş istekte durdu. |
| `R09-ISOLATION`, `R09-RACE`, `R09-INPUT[*]`, `R09-EXPIRY[*]` | A yazımları B satırlarını ve seçimini korudu. Eşzamanlı yazım 200/409 ve tek denetim satırı. Yanlış birim, yön, tutar, süre ve gerekçe 400. Süre dolunca taze otomatik tutar görüldü. Bayat veya eksik veride UNAVAILABLE ve boş tutar kaldı. |
| `R09-COMMERCE` | 1.250,00 TL satış, 800,00 TL hurda bedeli ve 450,00 TL takas farkı otomatik ve manuel fiyat güncellemelerinden sonra aynı kaldı. |
| `PANEL-MARKET[1366x768]`, `PANEL-MARKET[1920x1080]` ve `WEB-04[*]` | TV ve vitrin aynı çok kalemli yayını gösterdi. 13 saniyelik manuel tutar çevrimdışı süresi dolunca kaldırıldı. Bağlantı geri geldiğinde 5.050,00 otomatik fiyat yeniden okundu. Gecikmiş eski yayın yeni görünümü geri almadı. |
| `R09-PORT[3000,5080]` ve `R09-MANUAL[clean]` | Önceki Bilsoft oturumu sahiplik denetimiyle kapandı. Temiz oturumun 3000/5080 portları, A/B değerleri ve panel, TV, vitrindeki üç güncellik durumu doğrulandı. |

[Son TV kanıtı](<../../artifacts/panel-09/manual-check-attempt-2/browser/tv.png>) · [Son vitrin kanıtı](<../../artifacts/panel-09/manual-check-attempt-2/browser/vitrin.png>) · [Son panel kanıtı](<../../artifacts/panel-09/manual-check-attempt-2/browser/panel.png>) · [Açık başlatıcı](../../artifacts/panel-09/manual-launch-attempt-2.log)

## Gerçek sağlayıcı kabulü

**`R09-LIVE[production]` · Bloke.** 8 Aralık 2026’da üretim GoldAPI işçisi, loopback API ve geçici PostgreSQL ile dört çift için toplam **4** istek yaptı. Yapılandırılan süreç bütçesi **5**. Has gram satış ve USD/TRY ile EUR/TRY’nin iki yönü FRESH geldi. Gerçek yanıt doğrulanabilir has gram alış ve gümüş bid/ask tutarları sağlamadı, bu üç yön UNAVAILABLE kaldı. Ziynet ticari prim ve iskonto onayı ayrı önkoşuldur. Sentetik test bu önkoşulu yalnız kendi örnek değerleriyle karşılar. [Gerçek koşu kaydı](<../../artifacts/panel-09/live-attempt-1/logs/R09-LIVE[production].log>)

## Manuel kabul

Başlatıcı önceki Bilsoft oturumunu proje ve süreç sahipliğini denetleyerek kapatır ve standart portları yeniden kullanır. 09 modu sentetik GoldAPI ve sentetik HTTPS oturum sağlayıcısı açar. Gerçek sağlayıcı kotasını kullanmaz. Şube **A** için TV, vitrin ve panel aynı yayın satırlarını gösterir. Panel tablosu kamu seçimi dışında bırakılan satırları da yönetime açık tutar.

### Terminal 1 · Derleme

Hazır ortamı kullanıyorsanız Terminal 3’ten başlayabilirsiniz.

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

### Terminal 2 · Kabul ortamı

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual --market
```

### Terminal 3 · Tarayıcı

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
node src/web/node_modules/playwright/cli.js open --channel chrome --ignore-https-errors http://127.0.0.1:3000/panel/fiyatlar
```

Chrome komutu sentetik sağlayıcının yerel HTTPS sertifikasını kabul eder. **A · Makas yöneticisi** ile `demo` şubesini açın. B panelini ayrı oturumda **B · Makas yöneticisi** ile açın. [Fiyat paneli](http://127.0.0.1:3000/panel/fiyatlar) · [A TV](http://127.0.0.1:3000/tv) · [A vitrin](http://127.0.0.1:3000/vitrin) · [B TV](http://127.0.0.1:3000/tv/demo-b) · [B vitrin](http://127.0.0.1:3000/vitrin/demo-b)

### Terminal 4 · HTTP doğrulaması

```sh
curl -fsS http://127.0.0.1:5080/health/ready
curl -fsS http://127.0.0.1:5080/api/v1/public/stores/demo/prices
curl -fsS http://127.0.0.1:5080/api/v2/public/stores/demo/prices
curl -fsS http://127.0.0.1:5080/api/v2/public/stores/demo-b/prices
```

| `M09-01` başlangıç · A | Alış | Satış | Durum ve kaynak |
| --- | ---: | ---: | --- |
| Has gram altın | 4.900,00 TL/has g | 5.050,00 TL/has g | FRESH · GoldAPI alış, şube satış kuralı |
| Çeyrek altın | 7.827,81 TL/adet | 8.218,97 TL/adet | FRESH · Sentetik onaylı ziynet kuralı, 50 TL iskonto ve 100 TL prim |
| Yarım ve tam altın | — | — | UNAVAILABLE · Onaylı ticari kural eksik |
| Gram gümüş | 48,00 TL/g | 49,00 TL/g | STALE · Saklanan 120 saniyeden eski sentetik gözlem |
| USD/TRY | 34,10 TL/USD | 34,30 TL/USD | FRESH · GoldAPI |
| EUR/TRY | — | — | UNAVAILABLE · Sentetik sağlayıcı kesintisi |

B, has gram satışta **6.120,00 TL/has g · FRESH** ve çeyrek satışta **9.939,23 TL/adet · FRESH** gösterir. B’nin diğer yönleri UNAVAILABLE. V1 A için yalnız **5050.00, SELL** satırıdır. Panel virgüllü, kamu ekranları ve JSON noktalı fiyat gösterir.

| Kimlik | Panel adımı | Panel, TV ve vitrinde beklenen |
| --- | --- | --- |
| `M09-02[60s]` | **Manuel fiyat gir** → Has Gram Altın → **Satış**, **5.222,50** (forma `5222,50`), **60** saniye, `Sentetik 09 kabulü` gerekçesi → **Manuel fiyatı kaydet**. | A satış **5.222,50, FRESH, Manuel**. A alış **4.900,00, FRESH**. Gümüş STALE ve EUR UNAVAILABLE sürer. B satış **6.120,00, FRESH**. V1 A otomatik **5050.00**. Gerekçe kamu API’sine ve ekranlara çıkmaz. |
| `M09-03[60s]` | Sürenin bitmesini bekleyin. | A satış sonraki fiyat okumasında **5.050,00, FRESH, Şube satış kuralı**. B ve diğer kalemlerin fiyatı aynı kalır. |
| `M09-04[30s]` | **EUR/TRY → Satış**, `37,00`, **30** saniye ve gerekçe girin. | A EUR satış süresince **37,00, FRESH, Manuel**. EUR alış UNAVAILABLE. Süre bitince A’nın EUR satışı tekrar **—, UNAVAILABLE**. Altın ve USD FRESH, gümüş STALE. |
| `M09-05[selection]` | **EUR/TRY kamu yayını** seçimini kaldırın ve **Yayın seçimini kaydet**’e basın. | A TV ve vitrinden EUR satırı kalkar. A panelinde EUR’nun iki yönü UNAVAILABLE ve seçim kutusu boş. B TV/vitrinde EUR satırı UNAVAILABLE olarak görünür. |
| `M09-06[view-only]` | Ayrı oturumda **A · Salt okuma** ile fiyatları açın. | A kalemleri, kaynakları ve durumları görünür. Panelde manuel fiyat yazma ve seçim düzenleme düğmeleri görünmez. TV ve vitrin A’nın yayınını sürdürür. |

### Standart portlarda yürütülen kabul koşusu

8 Aralık 2026’da kullanıcının isteğiyle **M09-01–M09-06** Chrome’da çalıştırıldı. Altı adımın son sonucu **Geçti**. EUR satış adımının ilk denemesinde test, kamu ekranındaki Manuel etiketiyle birlikte gösterilen kaynak saatini dikkate almadığı için zaman aşımına uğradı. Seçici düzeltildi ve 30 saniyelik tekrar Geçti. PostgreSQL denetim kontrolünde iki EUR denemesi, bir has gram denemesi ve A’nın tek seçim sürümü doğrulandı. B’de yazım yoktu.

Ticari işlem, gümüş kesintisi, gümüşün yeniden bağlanması ve v1 regresyonları tekrar Geçti. Kabul ortamı standart portlarda yeniden açıldı. Temiz veritabanı ile panel, TV ve vitrin başlangıcı doğrulandı. [Test kimlikleri, komutlar, sonuçlar ve ekran kanıtları](../../artifacts/panel-09/standard-acceptance.md)

`M09-KABUL[kullanıcı]` · **Çalıştırılmadı.** Beklenen, bu adımların kullanıcı tarafından kabul edilmesidir. Gözlem ve kullanıcı kabulü bekleniyor. Komut, gerçek çıkış ve süre uygulanamaz.
