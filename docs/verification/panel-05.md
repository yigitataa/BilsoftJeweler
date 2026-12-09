# 05 · TL kasa, hareketler ve gün sonu

Güncel kasa kapanışında fark için ikinci onay verilebilir. Aşağıdaki 05 kayıtları ilk kapanış kuralının kanıtıdır. [Kasa farkı onayı ve 015 doğrulaması](cash-count-confirmation.md)

Güncel sürüm aynı iş günü içinde kapanışı arşivleyerek kasayı yeniden açabilir. [Kasa yeniden açılışı](cash-reopening.md)

## İşlev sözleşmeleri

| İşlev | Girdi | Çıktı ve hata davranışı | Test |
| --- | --- | --- | --- |
| [Kasa açılışı](../../src/api/Cash/CashEndpoints.cs) · [004 migration](../../db/migrations/004_cash_register.sql) | Doğrulanmış şube üyeliği, `cash.open`, sıfır veya daha büyük açılış TL tutarı. | 201 ve Europe/Istanbul iş günü için tek kasa kaydı. Aynı iş gününde tekrar açılış veya önceki günün hâlâ açık olması 409. Geçersiz tutar 400, yetkisiz üye 403, farklı şube 404. Şube başına bir açık gün kısmi benzersiz indeksle korunur. | `C05-OPEN[parallel]`, `C05-INPUT[*]`, `C05-DAY[23:59:59→00:00]` |
| [Kasa hareketi](../../src/api/Cash/CashStore.cs) · [Kasa API’si](../../src/api/Cash/CashEndpoints.cs) | Açık kasa günü, `cash.move`, istek kimliği, pozitif TL tutarı, tür ve gerekçe. İşlem referansı girilebilir ve boşsa hareket kimliğinden üretilir. | 201 ve şube, gün, tür, tutar, gerekçe, kullanıcı, zaman ve referans. Aynı istek aynı girdiyle 200, farklı girdiyle 409. Kapalı veya önceki iş günü 409. Kart/POS toplamı fiziksel nakitten ayrıdır. Geçersiz girdi 400, yetkisiz üye 403, farklı şube 404. | `C05-DEMO`, `C05-CENTS`, `C05-AUTH`, `C05-RACE[*]` |
| [Nakit mutabakatı ve kapanış](../../src/api/Cash/CashStore.cs) · [Kasa ekranı](../../src/web/app/panel/kasa/cash-register.tsx) | Seçili şubedeki açık gün ve yönetici için `cash.close` ile sayılan nakit. | Fiziksel beklenen nakit, ayrı POS toplamı, sayım ve fark. Fark varsa 409 ve fark ayrıntısı, gün açık kalır. Eşit sayım 200 ve tek kapanış. Kapanıştan sonra yeni hareket 409. Önceki açık gün tarihiyle görünür ve kapatılabilir. | `C05-DEMO`, `C05-CLOSE[parallel]`, `C05-RACE[*]`, `C05-UI[overnight]`, `PANEL-CASH[1366x768]`, `PANEL-CASH[1920x1080]` |
| [06 işlem bağlantısı](../../src/api/Cash/CashStore.cs) · [Ticari işlem fixture’ı](../../tests/integration/CashCommerceFixture.cs) | İşlemi açan çağıranın `ReadCommitted` PostgreSQL transaction’ı, doğrulanmış kullanıcı ve şube, işlem referansı, tür ve kararlı hareket kimliği. | `AppendCommerceMovementAsync` yetkili nakit/kart satış ve iadelerini aynı transaction’da yazar. Ortak kasa kilidi kullanılır. Kalıcılaştırma veya geri alma çağırana aittir. Güncel açık kasa ve ilgili satış/iade izni gerekir. HTTP uçları yalnız manuel türleri kabul eder. | `C05-COMMERCE`, `C05-AUTH` |

Tutarlar API’de iki ondalıklı metin, .NET’te `decimal` ve PostgreSQL’de `numeric` olarak işlenir. Sayım farkı **sayılan − beklenen** şeklinde hesaplanır. Kasa paneli açıkken iş günü ve toplamlar en geç sonraki 30 saniyelik sorguda, sekmeye dönüldüğünde veya **Yenile** ile tekrar okunur.

[01 ticari rol matrisi](panel-03.md#01-ticari-rol-matrisi) uyarınca kasiyer ve şube yöneticisi kasa açabilir, yalnız şube yöneticisi kapanış yapabilir. 01’de ayrı tanımlanmayan manuel hareket için 05’te `cash.move` kullanılır ve sentetik ortamda kasiyer ile şube yöneticisine verilir. `cash.open`, `cash.move`, `cash.close` sırasıyla `can_open_cash`, `can_write_cash_movement`, `can_close_cash` üyelik alanlarıdır. 06 işlem bağlantısı `can_create_sale` ve `can_return_sale` alanlarını denetler. Migration mevcut üyeliklere yeni izin atamaz. Satış ve iade ekranları 06 kapsamındadır.

## Otomatik doğrulama

Yerel ortam macOS 15.8.3 arm64, .NET 10.0.404, Node.js 22.23.2, npm 10.9.8 ve PostgreSQL 18.6. Tarayıcı koşularında PLAYWRIGHT_CHANNEL=chrome, Playwright 1.65.1 ve Chrome 158.0.8127.91 kullanıldı. Her kayıtta tam komut, gerçek çıkış kodu, süre, ortam, commit ve değişiklik kümesi bulunur.

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre (sn) | Kanıt |
| --- | --- | --- | --- | ---: | ---: | --- |
| `C05-MIGRATION[empty]` | Geçti | 001–004 boş PostgreSQL’e uygulanır. | İki RLS etkin kasa tablosu, sıfır kasa kaydı. | 0 | 0.791 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-MIGRATION[empty].log>) |
| `C05-MIGRATION[existing]` | Geçti | 04 stok, üyelik ve fiyat verileri korunur. | Tekil parça, ürün, üyelik ve fiyat aynı. Yeni izinler kapalı. | 0 | 1.349 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-MIGRATION[existing].log>) |
| `C05-DEMO` | Geçti | 2000 + 500 − 150 = 2350 nakit. Kart 300. −10 sayım farkı reddedilir. | 2350.00/300.00. 2340 ile 409 ve −10.00. 2350 ile kapanış 200. Sonraki hareket 409. | 0 | 1.182 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-DEMO.log>) |
| `C05-OPEN[parallel]` | Geçti | İki açılıştan biri kabul edilir. | 201/409 ve bir açık kasa. Doğrudan ikinci açık gün yazımı SQLSTATE 23505. | 0 | 1.114 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-OPEN[parallel].log>) |
| `C05-CLOSE[parallel]` | Geçti | İki kapanıştan biri kabul edilir. | 200/409 ve tek kapanış. | 0 | 1.109 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-CLOSE[parallel].log>) |
| `C05-AUTH` | Geçti | Açma, hareket ve kapanış rol ve şube ile sınırlandırılır. | Oturumsuz 401, salt okuma/kasiyerin kapanışı 403, farklı şube 404. Doğrudan salt okuma yazımı 42501. | 0 | 1.143 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-AUTH.log>) |
| `C05-CENTS` | Geçti | Kuruşlar tam, nakit çıkışı ayrı, tekrar kararlı. | 0.20 nakit, 0.01 POS. Tekrarda aynı satır, değişen tutar 409, ek ondalık ve gerekçesiz hareket 400. | 0 | 1.133 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-CENTS.log>) |
| `C05-DAY[23:59:59→00:00]` | Geçti | İstanbul gece yarısında önceki kasa açık kalır. | 3 Aralık kasası açık, 4 Aralık açılışı 409. 3 Aralık kapanınca 4 Aralık açıldı. | 0 | 1.141 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-DAY[23:59:59→00:00].log>) |
| `C05-RACE[movement-first]` | Geçti | Önce yazılan hareket kapanışa dahil edilir. | İki istek aynı PostgreSQL kilidinde. Hareket 201, kapanış 200, beklenen 2500.00. | 0 | 1.155 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-RACE[movement-first].log>) |
| `C05-RACE[close-first]` | Geçti | Önce kapanırsa hareket kapalı kasa nedeniyle reddedilir. | Kapanış 200, hareket 409/cash_closed, kalıcı hareket yok. | 0 | 1.136 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-RACE[close-first].log>) |
| `C05-COMMERCE` | Geçti | Çağıranla aynı transaction’da satış/iade, geri alma ve yetki. | Geri alınan satış satırı ve hareket yok. Commit edilen satış/iade sonuçları 3150.00 nakit, 275.00 POS ve dört hareket. | 0 | 1.248 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-COMMERCE.log>) |
| `C05-INPUT[-1]` | Geçti | Negatif açılış 400. | 400 ve kasa günü yazılmadı. | 0 | 1.020 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-INPUT[-1].log>) |
| `C05-INPUT[0.001]` | Geçti | Üç ondalıklı açılış 400. | 400 ve kasa günü yazılmadı. | 0 | 1.030 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-INPUT[0.001].log>) |
| `C05-INPUT[1000000000000]` | Geçti | Üst sınırı aşan açılış 400. | 400 ve kasa günü yazılmadı. | 0 | 1.031 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-INPUT[1000000000000].log>) |
| `PANEL-CASH[1366x768]` | Geçti | Kasa demo sırası, rol ve şube ayrımı. | 2350.00/300.00, 2340.00 sayım 409, 2350.00 sayım 200, son hareket 409. | 0 | 4.300 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/PANEL-CASH[1366x768].log>) |
| `PANEL-CASH[1920x1080]` | Geçti | Büyük ekranda aynı demo. | Dört toplam aynı satırda. Kapanış ve şube geçişleri doğrulandı. | 0 | 4.199 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/PANEL-CASH[1920x1080].log>) |
| `C05-UI[overnight]` | Geçti | Önceki açık gün panelde tarihini korur. | Eski kasa gösterildi ve kapatıldı, yeni gün açıldı. | 0 | 2.572 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-UI[overnight].log>) |
| `C05-PORT[standard]` | Geçti | Mevcut başlatıcı 3000/5080 ile kabul örneğini çalıştırır. | Web ve API 200, Chrome kasa örneği geçti, geçici süreçler temiz kapandı ve portlar boş. | 0 | 4.873 | [Koşu](<../../artifacts/panel-05/final-attempt-1/logs/C05-PORT[standard].log>) |

03 oturum, şube ve fiyat kuralı, 04 stok ve etiket, kamu API/TV/vitrin, GoldAPI, .NET ve PostgreSQL regresyonları geçti. İlk üç kasa tarayıcı denemesi Chrome’un POST yanıt gövdesini test okuyamadan bırakması nedeniyle kaldı. Yazım durumunu ve kalıcı kasa görünümünü ayrı doğrulayan tekrarlarda üç test de geçti.

[Tam regresyon ve ilk tarayıcı denemeleri](../../artifacts/panel-05/regression-attempt-1/index.json) · [İlk kasa API koşuları](../../artifacts/panel-05/api-attempt-1/index.json) · [Düzeltilen tarayıcı koşuları](../../artifacts/panel-05/cash-browser-attempt-2/index.json) · [Son build ve standart port koşusu](../../artifacts/panel-05/final-attempt-1/index.json).

## Kabul durumu

| Kimlik | Durum | Beklenen ve gözlenen | Koşu |
| --- | --- | --- | --- |
| `M05-01`–`M05-06` | Geçti | Kullanıcı 3 Aralık 2026’da 05 manuel kabulünün geçtiğini bildirdi. | Kullanıcı bildirimi için komut, çıkış kodu ve süre uygulanamaz. Önceki Chrome koşusu 0 / 5.639 sn. [Adım sonuçları ve kanıtlar](../../artifacts/panel-05/manual-browser-results.md) |

## Manuel kabul

Başlatıcı mevcut Bilsoft süreçlerinin sahipliğini doğrular, önceki Bilsoft oturumunu temiz kapatır ve web için `127.0.0.1:3000`, API için `127.0.0.1:5080` portlarını kullanır. Farklı bir uygulama bu portlardan birini kullanıyorsa çakışma bildirilir. Terminal 2’de Ctrl+C geçici ortamı ve geçici verileri kapatır.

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

**Terminal 3 · Chrome aç**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
node src/web/node_modules/playwright/cli.js open --channel chrome --ignore-https-errors http://127.0.0.1:3000/panel/kasa
```

Bu ayrı Chrome oturumu geçici sentetik sağlayıcının HTTPS sertifikasını kabul eder.

| Hesap | Şube ve izin |
| --- | --- |
| A · Kasiyer | `demo`, kasa açma ve hareket |
| A · Şube yöneticisi | `demo`, kasa açma, hareket ve kapanış |
| A · Salt okuma | `demo`, yalnız okuma |
| B · Makas yöneticisi | `demo-b`, kendi şubesinde kasa açma, hareket ve kapanış |

| Kimlik | İşlem | Beklenen sonuç |
| --- | --- | --- |
| `M05-01` | [Kasa panelinde](http://127.0.0.1:3000/panel/kasa) **A · Kasiyer** ile giriş yapın. **Açılış bakiyesi (TL)** alanına `2000,00` girip **Kasayı aç** seçin. | `demo` şubesinde bugünün İstanbul iş günü **Açık**. Beklenen nakit **2.000,00 TL**, kart/POS **0,00 TL**. [API hazırlık](http://127.0.0.1:5080/health/ready) HTTP 200. |
| `M05-02` | **Hareket kaydet** formunda **Nakit girişi** için `500,00`, `Kasa takviyesi`, `DEMO-IN` girin. **Gider** için `150,00`, `Ofis gideri`, `DEMO-EXP` girin. **Kart/POS tahsilatı** için `300,00`, `POS tahsilatı`, `DEMO-POS` girin. | Üç satır kullanıcı, zaman, tutar ve referanslarla görünür. Beklenen nakit **2.350,00 TL**, kart/POS **300,00 TL**. Kasiyerde kapanış formu görünmez. |
| `M05-03` | Çıkış yapın ve **A · Şube yöneticisi** ile aynı şubeye girin. **Sayılan nakit (TL)** alanına `2340,00` girip **Günü kapat** seçin. | **−10,00 TL** fark görünür. Kapanış reddedilir ve gün **Açık** kalır. |
| `M05-04` | Sayımı `2350,00` yapıp tekrar **Günü kapat** seçin. Sayfayı yenileyin. | Gün **Kapalı**, sayılan nakit **2.350,00 TL**, fark **0,00 TL**. Hareket ve kapanış formları kapanır. API yeni hareketi 409 ile reddeder. |
| `M05-05` | Çıkış yapın, **A · Salt okuma** ile açın. Ardından **B · Makas yöneticisi** hesabına geçin. | A aynı kapanışı ve üç hareketi görür. B’nin `demo-b` şubesinde kasa kaydı yoktur. |
| `M05-06` | **A · Şube yöneticisi** ile `demo` şubesine dönün. | Aynı günün kapanışı tekrar görünür ve ikinci açılış sunulmaz. |
