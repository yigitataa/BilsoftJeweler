# TV ve vitrin doğrulaması

WEB-01–05, macOS 15.8.3 arm64 üzerinde Playwright 1.65.1 ve Chrome 158.0.8127.37 ile çalıştırıldı. Her koşuda Next.js üretim derlemesi, gerçek ASP.NET Core Kestrel API'si (`Production`) ve geçici PostgreSQL 18.6 kümesi kullanıldı. Kuyumculuk kuru ve şube kayıtları sentetik fixture verisiydi. Makas değişimi mevcut fiyat operatörü ile PostgreSQL'e yazıldı. Kimlik sağlayıcısı ve ayrı bir ASP.NET test hostu kullanılmadı.

| Kimlik | Son durum | Beklenen | Son gözlem | Çıkış / koşu süresi | Koşu |
| --- | --- | --- | --- | --- | --- |
| WEB-01 | Geçti | İki ekranda açılışta aynı REST yayını ve 5 saniyelik sorgulama. | İlk istek TV 137,7 ms, vitrin 139,3 ms. İkinci isteğe kadar TV 4997,7 ms, vitrin 5001,3 ms. İki ekranda 5050.00, v1 ve aynı kaynak zamanı göründü. | 0 / 8,865 sn | [1](WEB-01.attempt-1.log) · [2](WEB-01.attempt-2.log) |
| WEB-02 | Geçti | Aynı snapshot ile %1 → %2, 5050.00/v1 → 5100.00/v2, ekran başına ≤10 sn. | PostgreSQL'de bir snapshot ve %1, %2 makas geçmişi. Kaynak zamanı iki ekranda aynı kaldı. TV 4864,4 ms, vitrin 4874,5 ms. | 0 / 8,903 sn | [1](WEB-02.attempt-1.log) · [2](WEB-02.attempt-2.log) |
| WEB-03 | Geçti | Yeni yanıt yokken kaynak süresi dolunca 5050.00/v1 ve `STALE`. | Playwright tarayıcı ağını kesti. TV kaynak süresinin bitimine 29 ms, vitrin 20 ms kala `STALE` gösterdi. Tutar, sürüm ve kaynak zamanı korundu. | 0 / 13,523 sn | [1](WEB-03.attempt-1.log) · [2](WEB-03.attempt-2.log) |
| WEB-04[older-http] | Geçti | v2'den sonra ulaşan v1, görünümü geri almaz. | Playwright gerçek HTTP v1 yanıtını bekletip v2 ekranda göründükten sonra iletti. İki ekran 5100.00/v2 olarak kaldı. Yanıt gövdesi gerçek API'den geldi. | 0 / 18,931 sn | [1](WEB-04%5Bolder-http%5D.attempt-1.log) · [2](WEB-04%5Bolder-http%5D.attempt-2.log) |
| WEB-04[reconnect] | Geçti | Tarayıcı yeniden çevrimiçi olunca REST ile yeni yayın doğrulanır. | Ağ emülasyonu kapatıldıktan sonra iki ekran da 12,4 ms içinde yeni kaynak zamanı, 6060.00/v2 ve `FRESH` gösterdi. | 0 / 13,514 sn | [1](WEB-04%5Breconnect%5D.attempt-1.log) · [2](WEB-04%5Breconnect%5D.attempt-2.log) |
| WEB-05 | Geçti | Snapshot yoksa API 200 ve ekranda `UNAVAILABLE`. | İki ekranda `UNAVAILABLE` göründü. Tutar, sürüm ve kaynak zamanı boş gösterildi. | 0 / 3,103 sn | [1](WEB-05.attempt-1.log) · [2](WEB-05.attempt-2.log) |
| WEB-API-BUILD | Geçti | Release API derlenir. | 0 uyarı, 0 hata. | 0 / 0,572 sn | [Koşu](WEB-API-BUILD.attempt-1.log) |
| WEB-BUILD | Geçti | Web üretim derlemesi ve TypeScript kontrolü geçer. | Derleme, TypeScript kontrolü ve rota üretimi tamamlandı. | 0 / 2,115 sn | [Koşu](WEB-BUILD.attempt-1.log) |
| WEB-SMOKE | Geçti | Ana sayfa Türkçe başlıkla 200, bilinmeyen rota 404 döner. | S-01[web-home] 200, S-01[web-missing] 404. Koşu yalnızca Next.js kullandı. | 0 / 0,423 sn | [Koşu](WEB-SMOKE.attempt-1.log) |

WEB-02'de her ekran için süre, makas yazma komutunun başlatılmasından tarayıcıda 5100.00/v2/`FRESH` görünene kadar ölçüldü. Ölçüm komutun çalışma süresini de kapsar. Her iki ekran 10 saniye hedefinin içinde kaldı. Tarayıcı, kaynağın kalan süresini REST isteğinin başlangıcından saydığı için `STALE` ağ ve sunucu gecikmesi kadar erken görünebilir.

Son koşunun ekran görüntüleri [TV 16:9, 1920×1080](attempt-2/WEB-02-16x9.png) ve [vitrin 9:16, 900×1600](attempt-2/WEB-02-9x16.png). İlk koşunun görüntüleri [TV 16:9](WEB-02-16x9.png) ve [vitrin 9:16](WEB-02-9x16.png).

## Uygulama girişleri

- Ekran rotası `screen` ve isteğe bağlı şube slug'ını alır. `/tv` ve `/vitrin` varsayılan `demo` yayını ile açılır. Bilinmeyen ekranlar ve birden fazla şube segmenti 404 döner. Ekran bileşeni API tutarını, kaynak zamanını (TSİ), yayın sürümünü ve güncelliği gösterir. Veri yoksa boş alanlarla `UNAVAILABLE` görünür. WEB-01, WEB-02, WEB-05 ve WEB-SMOKE. [Rota](../../../src/web/app/%5Bscreen%5D/%5B%5B...store%5D%5D/page.tsx) · [Ekran](../../../src/web/app/price-display/price-display.tsx)
- Kamu fiyat geçidi şube slug'ını alır ve `PRICING_API_URL` altındaki aynı REST adresini önbelleksiz çağırır. Başarılı JSON'u ve API hata durum kodlarını iletir. Ulaşım hatasında 503 döner. WEB-01, WEB-02 ve WEB-05 gerçek JSON yolunu doğrular. [REST geçidi](../../../src/web/app/api/v1/public/stores/%5Bslug%5D/prices/route.ts)
- Fiyat okuyucu şube slug'ını alır ve son kabul edilen yayını döndürür. İlk REST sorgusunu açılışta, sonraki sorguları 5 saniyede bir ve çevrimiçi olayında yapar. Daha eski sürümü ve geçersiz yanıtı yok sayar. Ağ hatasında son yayını ve güncellik sayacını korur. Yeni snapshot gelmezse `STALE` olur. WEB-01–05. [Fiyat okuyucu](../../../src/web/app/price-display/use-public-price.ts) · [Playwright senaryoları](../../../tests/e2e/price_screens.mjs) · [Koşucu](../../../tests/e2e/run_price_screens.py)
