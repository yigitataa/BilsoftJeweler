# Demo fiyat doğrulaması

U-01–08 ve API-01–02 kapsamındaki 22 örneğin son koşusu geçti. Birim örnekleri .NET 10 konsolunda çalıştı. HTTP örnekleri aynı süreçte ASP.NET Core Kestrel’i `Testing` ortamında `127.0.0.1` üzerinde dinamik bir portta başlattı ve `HttpClient` ile gerçek HTTP yanıtı aldı. Her örnek kendi `TestClock` (`TimeProvider`) örneğini ve süreç belleğindeki şube durumunu kullandı. Son geçerli kur, makas ve yayın sürümü bu bellekte tutuldu. PostgreSQL entegrasyonu ADR-01’deki kalıcı veri adımına ait.

Ortam macOS 15.8.3 arm64, .NET SDK 10.0.404 ve ASP.NET Core 10.0.15. Git tabanı `bb04c4092338b3d4f6546cbe3c9fa13d0d4c8c5a`. Test edilen çalışma ağacının kaynak listesi ve SHA-256 değerleri [girdi kaydında](inputs-9163c6a3ff3d.sha256) yer alıyor. Her kanıt dosyası tam komutu, ortamı, değişiklik kümesini, gerçek çıkış kodunu, süreyi ve ham çıktıyı içeriyor.

## Son koşular

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre (s) | Kanıt |
| --- | --- | --- | --- | --- | --- | --- |
| U-01 | Geçti | 5000 ve 0.01 → 5050 | `decimal` 5050 | 0 | 0.038 | [Koşu](U-01.attempt-1.log) |
| U-02 | Geçti | 0.02 ile aynı snapshot → `5100.00`, sürüm 2 | `5050.00` → `5100.00`, sürüm 1 → 2, kaynak zamanları aynı | 0 | 0.050 | [Koşu](U-02.attempt-1.log) |
| U-03[5001] | Geçti | 5051.01 → 5055 | 5055 | 0 | 0.037 | [Koşu](U-03.5001.attempt-1.log) |
| U-03[5000] | Geçti | 5050 tam kat olarak kalır | 5050 | 0 | 0.035 | [Koşu](U-03.5000.attempt-1.log) |
| U-04[0] | Geçti | Sıfır kur reddedilir | Hesap `null`, teslim `false`, mevcut yayın korundu | 0 | 0.044 | [Koşu](U-04.0.attempt-1.log) |
| U-04[-1] | Geçti | Negatif kur reddedilir | Hesap `null`, teslim `false`, mevcut yayın korundu | 0 | 0.039 | [Koşu](U-04.-1.attempt-1.log) |
| U-04[TRY_PER_OUNCE] | Geçti | Uyumsuz birim reddedilir | Hesap `null`, teslim `false`, mevcut yayın korundu | 0 | 0.042 | [Koşu](U-04.TRY_PER_OUNCE.attempt-1.log) |
| U-04[decimal.MaxValue] | Geçti | Taşan hesap reddedilir | Hesap `null`, teslim `false`, mevcut yayın korundu | 0 | 0.044 | [Koşu](U-04.decimal.MaxValue.attempt-1.log) |
| U-05[89s] | Geçti | `FRESH` | `FRESH` | 0 | 0.034 | [Koşu](U-05.89s.attempt-1.log) |
| U-05[90s] | Geçti | `STALE` | `STALE` | 0 | 0.039 | [Koşu](U-05.90s.attempt-1.log) |
| U-05[91s] | Geçti | `STALE` | `STALE` | 0 | 0.039 | [Koşu](U-05.91s.attempt-1.log) |
| U-06 | Geçti | 100 saniye önce gözlenen kur yeni teslim edilse de `STALE` | `STALE`, `receivedAt` gözlemden 100 saniye sonra | 0 | 0.035 | [Koşu](U-06.attempt-1.log) |
| U-07 | Geçti | Geçerli kaynak yoksa `UNAVAILABLE`, tutar ve sürüm boş | `UNAVAILABLE`, tutar ve sürüm `null` | 0 | 0.037 | [Koşu](U-07.attempt-1.log) |
| U-08[older] | Geçti | Geç gelen eski kayıt reddedilir | Teslim `false`, `5155.00` ve sürüm 2 korundu | 0 | 0.035 | [Koşu](U-08.older.attempt-1.log) |
| U-08[duplicate] | Geçti | Aynı gözlem zamanının tekrarı reddedilir | Teslim `false`, `5155.00` ve sürüm 2 korundu | 0 | 0.036 | [Koşu](U-08.duplicate.attempt-1.log) |
| U-08[future] | Geçti | Teslimden ilerideki gözlem reddedilir | Teslim `false`, `5155.00` ve sürüm 2 korundu | 0 | 0.036 | [Koşu](U-08.future.attempt-1.log) |
| API-01[demo] | Geçti | 200, fiyat alanları ve makas değişince yeni sürüm | 200, `"5050.00"` → `"5100.00"`, sürüm 1 → 2, UTC alanları doğrulandı | 0 | 0.195 | [Koşu](API-01.demo.attempt-2.log) |
| API-01[unknown] | Geçti | 404 | 404 | 0 | 0.154 | [Koşu](API-01.unknown.attempt-1.log) |
| API-02[89s] | Geçti | 200 ve `FRESH` | 200, `FRESH`, `"5050.00"` | 0 | 0.159 | [Koşu](API-02.89s.attempt-1.log) |
| API-02[90s] | Geçti | 200 ve `STALE` | 200, `STALE`, `"5050.00"` | 0 | 0.172 | [Koşu](API-02.90s.attempt-1.log) |
| API-02[91s] | Geçti | 200 ve `STALE` | 200, `STALE`, `"5050.00"` | 0 | 0.171 | [Koşu](API-02.91s.attempt-1.log) |
| API-02[no-source] | Geçti | 200, `UNAVAILABLE`, `amount: null` | 200, `UNAVAILABLE`, tutar, sürüm ve snapshot zamanları JSON `null` | 0 | 0.179 | [Koşu](API-02.no-source.attempt-1.log) |

## Ön koşullar ve önceki denemeler

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre (s) | Kanıt |
| --- | --- | --- | --- | --- | --- | --- |
| restore, 1. deneme | Bloke | Kilitli geri yükleme başarılı | SDK’nın varsayılan `.dotnet` dizinine yazma izni yoktu | 1 | 0.074 | [Koşu](restore.attempt-1.log) |
| restore, 2. deneme | Geçti | Kilitli geri yükleme başarılı | Geçici `DOTNET_CLI_HOME` ile iki proje geri yüklendi | 0 | 0.606 | [Koşu](restore.attempt-2.log) |
| build | Geçti | API ve test Release derlemeleri başarılı | 0 uyarı, 0 hata | 0 | 42.505 | [Koşu](build.attempt-1.log) |
| API-01[demo], 1. deneme | Bloke | 200 ve fiyat sözleşmesi | Kısıtlı ortamda yanıt alınmadan koşu kesildi. HTTP kontrolü sonraki yerel port erişimli koşuda tamamlandı. | Koşu sarmalayıcısı 130, test çıkışı kaydedilemedi | Kaydedilemedi | [Koşu](API-01.demo.attempt-1.log) |

## Sağlayıcıdan HTTP yanıtına

1. `Program` uygulamayı `ApiApplication.Build(builder)` ile kurar. Yapılandırmadan başlangıç makasını, ham kuru ve ilk teslim seçeneğini okur. Varsayılan yapay kur başlangıçta bir kez teslim edilir. İlk teslim kapalıysa veya kur reddedilirse boş fiyat durumu okunabilir. `API-01[demo]` ve `API-02[no-source]` bu iki başlangıç yolunu çalıştırır. [Program.cs](../../../src/api/Program.cs) · [ApiApplication.cs](../../../src/api/ApiApplication.cs) · [HTTP testleri](../../../tests/integration/PriceApiTests.cs)
2. `DemoRateProvider.Deliver(rawAmount, observedAt, unit, symbol, direction)` gözlem zamanını UTC’ye çevirir, `receivedAt` değerini `TimeProvider` üzerinden damgalar ve `DemoPriceStore.TryAccept(snapshot)` çağırır. Depo kabulde `true` döner ve yeni yayın sürümü oluşturur. Hatalı sembol veya yön, geçersiz hesap, teslimden ilerideki gözlem ve mevcut gözlemle aynı veya daha eski kayıt `false` döndürür. Bu demo için geleceğe yönelik sapma toleransı sıfırdır. `U-04`, `U-06` ve `U-08` teslim ve ret sonuçlarını doğrular. [DemoRateProvider.cs](../../../src/api/Pricing/DemoRateProvider.cs) · [DemoPriceStore.cs](../../../src/api/Pricing/DemoPriceStore.cs) · [Birim testleri](../../../tests/unit/PriceUnitTests.cs)
3. `PriceCalculator.Calculate(rawAmount, unit, spread)` önce `rawAmount * (1 + spread)` hesaplar, ardından 5 TL’nin üst katına çıkar. Tam katı korur. Sonuç `decimal` değeridir. Birim uyumsuzsa, değer sıfır veya negatifse ya da hesap taşarsa `null` döner. `U-01`, `U-03` ve `U-04` bu hesap yollarını çalıştırır. [PriceCalculator.cs](../../../src/api/Pricing/PriceCalculator.cs)
4. `DemoPriceStore.TrySetSpread(nextSpread)` aynı snapshot’ı yeni makasla yeniden hesaplar. Etkin bir değişiklikte yeni yayın sürümü üretir. Hesap başarısızsa `false` döndürür ve önceki yayını korur. Kaynak yoksa makası sonraki teslim için belleğe alır. Aynı makas tekrar uygulanırsa mevcut sürüm korunur. `U-02` ve `API-01[demo]` yeniden hesabı ve sürüm değişimini doğrular. [DemoPriceStore.cs](../../../src/api/Pricing/DemoPriceStore.cs)
5. `ApiApplication.GetPrices(slug, store)` bilinmeyen slug için 404 döner. `demo` için `DemoPriceStore.Read()` geçerli yayını ve `TimeProvider` saatini okur. `freshUntil` değeri `observedAt + 90 saniye` olarak hesaplanır. `serverTime` bu sınırdan önceyse `FRESH`, sınırda ve sonrasında `STALE` döner. HTTP 200 yanıtındaki `PriceResponse` üst düzeyde `serverTime` ve `prices` taşır. Her fiyat `symbol`, `amount`, `unit`, `direction`, `status`, `publicationVersion`, `observedAt`, `receivedAt` ve `freshUntil` içerir. `amount` noktalı iki basamaklı metindir. Geçerli kaynak yoksa `UNAVAILABLE` durumuyla tutar, sürüm ve snapshot zamanları `null` olur. `U-05`, `U-06`, `U-07` ve `API-01–02` bu okuma yollarını doğrular. [ApiApplication.cs](../../../src/api/ApiApplication.cs) · [DemoPriceStore.cs](../../../src/api/Pricing/DemoPriceStore.cs) · [PriceResponse.cs](../../../src/api/Pricing/PriceResponse.cs)
