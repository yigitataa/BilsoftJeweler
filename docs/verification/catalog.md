# Test kataloğu ve depo eşlemesi

Kimlikler Mimari Başlangıç ve Test Rehberi’nin ortam tablosundan (s. 4) ve ürün kataloğundan (s. 15–18) gelir. Depodaki mevcut otomatik test adlarıyla rehberdeki kimlikler aşağıda eşlenir. Köşeli parantez içindeki parametreler ayrı koşu sonuçlarıdır.

| Katalog | Geçme koşulu | Depodaki otomatik ad veya manuel kontrol |
| --- | --- | --- |
| ENV-01 | Git sürümü okunur. | Manuel `git --version` |
| ENV-02 | Git kökü proje dizinidir. | Manuel `git rev-parse --show-toplevel` |
| ENV-03 | Node sürümü `.nvmrc` ile eşleşir. | Manuel `node --version` |
| ENV-04 | npm sürümü `src/web/package.json` ile eşleşir. | Manuel `npm --version` |
| ENV-05 | Sabit .NET SDK ve ASP.NET Core 10 hazırdır. | Manuel `dotnet --version`, `dotnet --list-runtimes` |
| ENV-06 | Docker CLI ve motor erişilebilirdir. | Manuel `docker --version`, `docker version` |
| ENV-07 | PostgreSQL istemci ve küme araçları hazırdır. | Manuel `psql --version`, `initdb --version`, `pg_ctl --version` |
| ENV-08 | PostgreSQL bağlantısı ve API/web derlemeleri başarılıdır. | Ortak koşucuda `migration`, `build-api`, `build-web` |
| S-01 | Kilitli kurulum, API ve web derlemesi, canlılık ucu ve ilk sayfa çalışır. | Ortak koşucuda `restore-api`, `restore-tests`, `install-web`, `build-api`, `build-web`. TAP testleri `S-01[api-live]`, `S-01[api-method]`, `S-01[api-missing]`, `S-01[web-home]`, `S-01[web-missing]` |
| S-02 | DB kesintisinde canlılık 200 kalır, hazırlık 503 olur ve DB dönünce 200 olur. | PostgreSQL `S-02` / `readiness` |
| S-03 | Normal CI işi geçer. Hatalı test işi başarısız yapar ve rapor isimli artefakta yüklenir. | `Verification` iş akışında normal ve `failure_probe` koşuları. `S-03[dotnet-failure]`, `S-03[playwright-failure]`. Manuel job sonucu ve `verification-<run_attempt>-failure` içeriği |
| S-04 | İkinci temiz kopyada README komutu çalışır ve tüm beklenen kimlikler çıktıda bulunur. | Manuel ikinci temiz kurulum ve `.NET` TRX, TAP, PostgreSQL koşu dizini, Playwright JSON kimlik karşılaştırması |
| U-01 | 5000 ve %1 makas, 5050,00 satış fiyatı verir ve birim korunur. | .NET `U-01` |
| U-02 | Aynı kurda %2 makas fiyatı 5100,00 yapar. | .NET `U-02` |
| U-03 | 5048 → 5050, 5050 → 5050, 5050,01 → 5055. | .NET `U-03[5048]`, `U-03[5050]`, `U-03[5050.01]`. Ek regresyonlar `U-03[5000]`, `U-03[5001]` ham kur ve %1 makas kullanır. |
| U-04 | Sıfır kur, negatif kur ve uyumsuz birim fiyat üretmez. | .NET `U-04[0]`, `U-04[-1]`, `U-04[TRY_PER_OUNCE]`, `U-04[decimal.MaxValue]` |
| U-05 | 89 sn `FRESH`, 90 ve 91 sn `STALE`. | .NET `U-05[89s]`, `U-05[90s]`, `U-05[91s]` |
| U-06 | Snapshot yokken `UNAVAILABLE` ve boş tutar. | .NET `U-07` / `CheckUnavailable` |
| U-07 | Önceki kaynak zamanı güncel snapshot’ı ezmez. | .NET `U-08[older]` / `RejectOutOfOrder`. Tekrar koruması `U-08[duplicate]`. |
| U-08 | Eski kaynak yeni teslimle tazelenmez ve ileride gözlenen zaman reddedilir. | .NET `U-06` / `CheckDelayedDelivery`, `U-08[future]`. ADR-03’e göre gerçek sağlayıcıya özgü tolerans sağlayıcı entegrasyonunda belirlenir. |
| API-01 | Demo şubesi 200, `5050.00`, doğru birim/yön, zaman, durum ve sürüm döndürür. | PostgreSQL `AUTH-04` / `public_contract`. Ek .NET demo regresyonu `API-01[demo]`. |
| API-02 | Bilinmeyen slug 404, snapshotsız bilinen şube 200 ve `UNAVAILABLE`. | PostgreSQL `API-02[postgres]` / `unknown_or_empty`. Demo regresyonları `API-01[unknown]`, `API-02[no-source]`, `API-02[89s]`, `API-02[90s]`, `API-02[91s]`. |
| API-03 | Yetkili yazım aynı snapshot ile yeni yayın ve `5100.00` üretir. | PostgreSQL `API-03`, `API-03[no-fresh-rate]`, `API-03[missing-spread]` |
| API-04 | İki eşzamanlı yazım 200/409 verir ve tek sonuç kalıcıdır. | PostgreSQL `API-04[concurrent]` / `race_rule_http`. Ek regresyonlar `API-04` ardışık HTTP ve `DB-04` eşzamanlı CLI yazımı. |
| DB-01 | Boş kümede migration/fixture çalışır ve hazırlık 200 olur. | PostgreSQL `DB-01` / `migrate_empty` |
| DB-02 | PostgreSQL ve API yeniden başlatılınca kural ve yayın korunur. | PostgreSQL `DB-02` / `restart_persistence` |
| DB-03 | Kural, yayın ve bir denetim olayı atomik kaydolur. | PostgreSQL `DB-03` / `rule_transaction`, `API-03` |
| DB-04 | Denetim öncesi kontrollü hatadan sonra kısmi kayıt kalmaz. | PostgreSQL `DB-05` / `rollback` |
| DB-05 | Geçersiz işletme-şube bağı ve tekrar reddedilir, yayın korunur. | PostgreSQL `DB-05[constraints]` / `reject_invalid_branch_and_duplicate`. `DB-03` ayrıca eski ve gelecekteki olayları sınar. |
| AUTH-01 | Oturumsuz istek 401 ve kalıcı satırlar aynı. | PostgreSQL `AUTH-01` / `anonymous_rules` |
| AUTH-02 | A, B’nin özel kuralını okuyamaz veya yazamaz. | PostgreSQL `AUTH-02` / `branch_permissions` |
| AUTH-03 | A bağlamı B’ye erişemez ve havuzda bağlam temizlenir. | PostgreSQL `AUTH-03` / `pooled_isolation`, .NET test hostu `auth-rls` |
| AUTH-04 | Kamu fiyat alanları izin listesiyle aynı, özel alanlar dışarıda. | PostgreSQL `AUTH-04` / `public_contract` |
| WEB-01 | İki ekran aynı şubenin `5050.00`/v1 yayınını okur. | Playwright `WEB-01` |
| WEB-02 | Aynı snapshot ile iki ekran en geç 10 sn içinde `5100.00`/v2 gösterir. | Playwright `WEB-02` |
| WEB-03 | Son geçerli yayın, 90 sn eşiğinde `STALE` gösterilir. | Playwright `WEB-03` |
| WEB-04 | Kesintide son değer korunur ve gecikmiş v1, v2’yi ezmez. | Playwright `WEB-04[older-http]`, `WEB-04[reconnect]` |
| WEB-05 | Yatay ve dikey boyutlarda tutar/durum sığar, ekran görüntüsü saklanır. | Playwright `WEB-05[16x9]`, `WEB-05[9x16]`. Eski `WEB-05` adı veri yokluğu regresyonunu korur. Gerçek TV’de okunabilirlik ayrıca manuel kontrol edilir. |
| WEB-GOLD[refresh] | GoldAPI XAU/TRY gram tutarı ve kaynak zamanı PostgreSQL üzerinden iki ekrana ulaşır. Yeni kur ikinci yayın oluşturur ve istek sınırı uygulanır. | Kontrollü sağlayıcı taşımasıyla Playwright `WEB-GOLD[refresh]`. |
| WEB-GOLD[retention] | Yinelenen, gelecekteki ve geçersiz kur veya sağlayıcı hatası son yayını değiştirmez. Yetki/kota reddi çekimi durdurur. İki ekran 90 saniye eşiğinde `STALE` olur. | Kontrollü sağlayıcı taşımasıyla Playwright `WEB-GOLD[retention]`. |
| PANEL-SALE | Sol menü dikey, panel içeriği sol hizalı ve ana sayfa ortalıdır. Klavyeyle barkoda erişilir. Boş, bilinmeyen ve yinelenen barkod hataları görünür. Uzun ürün adı, sepet ve ödeme tutarı okunur. | Playwright `PANEL-SALE[1366x768]` ve `PANEL-SALE[1920x1080]` |
| PANEL-STOCK | Kart açılışı stoku sıfır bırakır. Tekil alım fiziksel, metal ve has gramı, Code 128 etiketi ve barkod aramayı doğrular. | Playwright `PANEL-STOCK[1366x768]` ve `PANEL-STOCK[1920x1080]` |
| PANEL-CASH | Kasa açılışı ve gerekçeli hareketler saklanır, kart toplamı ayrıdır. Sayım farkı kapanışı engeller, doğru nakit tutarı günü kapatır. | Playwright `PANEL-CASH[1366x768]` ve `PANEL-CASH[1920x1080]` |
| PANEL-PRICES | Panel, gerçek kamu ucu üzerinden kontrollü yayının tutar, zaman, sürüm ve durumunu gösterir. İlk HTTP 503 açıkça belirtilir. | Playwright `PANEL-PRICES[1366x768]` ve `PANEL-PRICES[1920x1080]` |

Panel oturumu, şube seçimi ve makas yönetimine ait `P03-*` senaryoları ile `AUTH-LIVE-01` durumu [03 doğrulama kaydında](panel-03.md) yer alır.

Ürün kartı, tekil stok, etiket ve port sözleşmesine ait `I04-*` örnekleri [04 doğrulama kaydında](panel-04.md) yer alır.

TL kasa, iş günü, eşzamanlı kapanış ve ticari işlem bağlantısına ait `C05-*` örnekleri [05 doğrulama kaydında](panel-05.md) yer alır.

Yetki testleri iki sentetik işletme ve şubeyi gerçek PostgreSQL üzerinde kullanır. Yönetim yazımı test hostunun sentetik oturumunu kullanır. Tarayıcı testleri üretim derlemesi, gerçek Kestrel ve PostgreSQL ile çalışır.

- [.NET birim testleri](../../tests/unit/PriceUnitTests.cs) ve [demo API testleri](../../tests/integration/PriceApiTests.cs)
- [API duman testi](../../tests/integration/live.test.mjs) ve [web duman testi](../../tests/e2e/home.test.mjs)
- [PostgreSQL ve yönetim API koşucusu](../../tests/integration/postgres_pricing.py)
- [TV ve vitrin senaryoları](../../tests/e2e/price_screens.mjs), [panel senaryoları](../../tests/e2e/panel_screens.mjs) ve [ortak yerel/CI koşucusu](../../tests/verify.py)
