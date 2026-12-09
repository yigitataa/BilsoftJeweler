# 09B · Tek yöneticiyle mağaza günü

## Giriş

Eski sentetik OIDC sağlayıcısı kendinden imzalı bir HTTPS sertifikası sunuyordu. Next.js, sadece kendi sürecine verilen test sertifikasıyla sağlayıcının keşif belgesini okuyabildi. Chrome yönlendirmeyi izlediğinde `NET::ERR_CERT_AUTHORITY_INVALID` döndürdü. Mevcut yerel yapılandırmada gerçek bir panel OIDC sağlayıcısı tanımlı değildi.

`--store-day`, pencereli Chrome için yalnızca `127.0.0.1` üzerinde HTTP dinleyen bir OIDC test sağlayıcısı açar. Mevcut Authorization Code, state, PKCE ve API JWT doğrulama akışı kullanılır. Next.js HTTP keşfini yalnızca açık fixture ayarı, sentetik istemci, loopback panel ve loopback API ile kabul eder. Keşif belgesindeki iki uç da aynı loopback sağlayıcıya ait olmalıdır. Anahtar geçici olarak test çalıştırıcısında oluşturulur. Chrome sertifika önkoşulu veya sistem güveni işlemi gerekmez. Üretim API’si bu test JWT’sini reddeder.

## İşlevler

| İşlev | Girdi | Çıktı ve hata davranışı | İlgili test |
| --- | --- | --- | --- |
| [Yerel OIDC](../../tests/e2e/panel_fixture.py) · [Panel oturumu](../../src/web/lib/panel-auth.ts) | `--manual --store-day`, loopback taban adresleri ve tek sentetik İşletme Yöneticisi. | Normal Chrome’da oturum açar. Geçersiz oturum başlangıcı veya yetkisiz belirteçte panel giriş ekranında hata gösterir. Üretim API’sinde test oturumu açılmaz. | `PANEL-09B-LOGIN[legacy-certificate]`, `PANEL-09B-LOGIN[production]`, `PANEL-09B-DAY[*]`, `09B-READY[3000,5080]` |
| [Mağaza özeti API](../../src/api/Management/StoreDayEndpoints.cs) · [Okuma](../../src/api/Management/StoreDayStore.cs) · [Panel](../../src/web/app/panel/store-day.tsx) | Doğrulanmış oturum ve seçili şube. Sunucu İstanbul iş gününü belirler. | Tedarikçi alımı, brüt perakende satış ve tam iade sayısı ile tutarı, satılabilir parça sayısı, kasa durumu ve son on işlem. Vadeli işlemler işlem değeriyle gösterilir. Kasadaki nakit mevcut hareketlerden ayrı hesaplanır. Oturumsuz istek 401, yabancı şube 404, depo hatası 503. Panel yüklenirken ve hata halinde tutar alanlarını gizler. Boş gün doğrulanınca izinlere göre kasa, ürün ve tedarikçi adımlarını açar. | `PANEL-09B-SUMMARY[states]`, `PANEL-09B-DAY[*]` |
| [Tedarikçi ekstresi](../../src/web/app/panel/cari/accounts.tsx) · [Stok](../../src/web/app/panel/stok/inventory.tsx) | Seçili şube, tedarikçi ve alım kimliği veya barkod. | Alım ekstresini ve ilgili satırı açar. Başarı bildiriminden veya ekstredeki barkoddan stok parçası ve etiket açılır. Biçimi geçerli olup şubede bulunamayan kayıt ekranda hata gösterir. | `PANEL-09B-DAY[*]`, `PANEL-STOCK[*]`, `PANEL-ACCOUNTS[*]` |
| [Hızlı Satış bağlantıları](../../src/web/app/panel/satis/quick-sale.tsx) · [Kasa kaydı](../../src/web/app/panel/kasa/cash-register.tsx) · [Kasa günü API](../../src/api/Cash/CashEndpoints.cs) | Şube, satış referansı veya kasa günü ve hareket kimliği. Barkod bilgisi satış kaydından gelir. | Özgün satış ve varsa iadesi açılır. Kasa günü seçilir ve ilgili hareket vurgulanır. Kapalı kasa veya önceki açık gün uyarısı Kasa’ya bağlanır. Olmayan kasa günü ve yabancı şube 404, depo hatası 503. Hareket kimliği yoksa ekranda bulunamadı mesajı görünür. | `PANEL-09B-DAY[*]`, `PANEL-SALE[*]`, `PANEL-CASH[*]`, `S06-AUTH`, `S06-ROLLBACK[*]` |
| [Şube seçimi](../../src/web/app/panel/panel-session.tsx) · [Kayıt bağlantıları](../../src/web/app/panel/record-links.ts) | Kullanıcının yetkili şubeleri, tarayıcı sekmesindeki seçim ve bağlantının şube kimliği. | Yenileme seçili şubeyi korur. Şube değişimi önceki ekranın verisini ve kayıt hedefini sıfırlar. Çıkış veya süre sonu seçimi siler. Oturumdan kaldırılan şube seçilemez. | `PANEL-09B-DAY[*]`, `P03-BRANCHES`, `P03-EXPIRY` |

## Otomatik doğrulama

Son API derlemesi 0 uyarı ve 0 hatayla tamamlandı. **113 PostgreSQL entegrasyon kontrolü** ve **40 mevcut tarayıcı kontrolü** son denemelerinde geçti. Kapsam stok, satış, iade, kasa, cari, altın, fiyat, şube yetkileri, TV ve vitrini içerir. Son 09B tarayıcı koşuları macOS arm64 üzerinde pencereli Google Chrome 158.0.8127.108 ve Playwright 1.65.1 ile çalıştı. Her kimliğin beklentisi, gözlemi, komutu, ortamı, kaynak kimliği, süre ve gerçek çıkışı ayrı logda bulunur. [Tüm koşular](../../artifacts/panel-09b/kosular.md)

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre (sn) | Kanıt |
| --- | --- | --- | --- | ---: | ---: | --- |
| `PANEL-09B-LOGIN[legacy-certificate]` | Geçti | Eski girişte Chrome sertifika hatası. | `/panel` 200, sağlayıcı yönlendirmesi `NET::ERR_CERT_AUTHORITY_INVALID`. | 0 | 2.700 | [Koşu](<../../artifacts/panel-09b/delivery-attempt-1/logs/PANEL-09B-LOGIN[legacy-certificate].log>) |
| `PANEL-09B-LOGIN[production]` | Geçti | Üretim API’si sentetik OIDC belirtecini reddeder. | Giriş doğrulanamadı. Oturum oluşmadı, özel özet 401. | 0 | 2.750 | [Koşu](<../../artifacts/panel-09b/delivery-attempt-1/logs/PANEL-09B-LOGIN[production].log>) |
| `PANEL-09B-SUMMARY[states]` | Geçti | Yükleme, 503 ve doğrulanmış boş gün ayrı görünür. | Yükleme ve 503’te tutar gösterilmedi. Tekrar denendiğinde boş gün ve stok 0 geldi. | 0 | 3.262 | [Koşu](<../../artifacts/panel-09b/delivery-attempt-1/logs/PANEL-09B-SUMMARY[states].log>) |
| `PANEL-09B-DAY[1366x768]` | Geçti | Tek yönetici, 800,00 TL vadeli alım, 1.250,00 TL nakit satış/iade, 2.000,00 TL kapanış ve şube ayrımı. | Stok 1 → 0 → 1, kasa 2.000,00 → 3.250,00 → 2.000,00 TL. Tedarikçi borcu 800,00 TL. Kayıt bağlantıları, yenileme, şube temizliği ve kapalı kasa yönlendirmesi görüldü. | 0 | 5.812 | [Koşu](<../../artifacts/panel-09b/delivery-attempt-1/logs/PANEL-09B-DAY[1366x768].log>) |
| `PANEL-09B-DAY[1920x1080]` | Geçti | Aynı tek yönetici senaryosu büyük ekranda. | Aynı tutarlar, bağlantılar, yenileme, şube ayrımı ve sıfır kapanış farkı. | 0 | 5.811 | [Koşu](<../../artifacts/panel-09b/delivery-attempt-1/logs/PANEL-09B-DAY[1920x1080].log>) |
| `09B-PORT[3000,5080]` | Geçti | Önceki Bilsoft başlatıcısı kapanır, iki port kullanılabilir. | Port sahipliği doğrulandı, önceki başlatıcı kapandı, 3000 ve 5080 yeniden ayrıldı. | 0 | 0.348 | [Koşu](<../../artifacts/panel-09b/standard-ports-attempt-2/logs/09B-PORT[3000,5080].log>) |
| `09B-READY[3000,5080]` | Geçti | Son derlemenin standart portlarında normal Chrome boş kabul özetini açar. | API 5080 ve web 3000 HTTP 200. Tek sentetik yönetici, iki yetkili şube, kasa açılışı yok ve stok 0. Ticari kayıt oluşturulmadı. | 0 | 1.293 | [Koşu](<../../artifacts/panel-09b/manual-ready-attempt-2/logs/09B-READY[3000,5080].log>) |

İlk iki mağaza günü denemesi, sırasıyla gezinme tamamlanmadan yenileme ve kasa hareketi için fazla dar seçici nedeniyle durdu. Mevcut satış regresyonu aynı tutarı gösteren satış ve iade alanını ayrı hedefleyecek şekilde güncellendi. Şube regresyonu artık yenilemede son yetkili şubenin korunduğunu ve sahte seçeneğin reddedildiğini doğrular. Üretim oturumu regresyonunun ilk koşusu zaman aşımına uğradı, tekrarında sentetik JWT ve eski test başlığı reddedildi. [Önceki ve son denemeler](../../artifacts/panel-09b/kosular.md)

## Manuel kabul

### Terminal 1 · Derleme

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

### Terminal 2 · Temiz kabul ortamı

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual --store-day
```

Bu komut mevcut Bilsoft süreçlerini port sahipliği denetimiyle kapatıp yeni ve boş bir kabul veritabanı başlatır. Terminali açık tutun. Ctrl+C geçici ortamı ve içindeki kabul verisini kapatır.

### Terminal 3 · Hazırlık ve Chrome

```sh
curl --fail --silent --show-error http://127.0.0.1:5080/health/ready
open -a "Google Chrome" http://127.0.0.1:3000/panel
```

**Giriş yap → İşletme Yöneticisi**. Bu sentetik hesap için parola girişi gerekmez. Şube olarak **demo** seçin. [Panel](http://127.0.0.1:3000/panel) · [API hazırlığı](http://127.0.0.1:5080/health/ready)

| Kimlik | İşlem | Beklenen |
| --- | --- | --- |
| `M09B-01` | Mağaza Özeti’nden **Kasayı aç**, açılış bakiyesi `2000,00`. | Kasa **Açık**, beklenen nakit **2.000,00 TL**. İlk özet boş, stok **0**. |
| `M09B-02` | Özetten **Ürün kartı oluştur**. SKU `DEMO-09B-01`, ad `Sentetik kolye ucu`, kategori `Kolye ucu`, milyem `925`, sabit fiyat `1250,00`. Cari Hesaplar’da kart türü **Tedarikçi**, kart adı `Sentetik Tedarikçi`. | İki kart kaydedilir. Satılabilir stok **0**, kasa **2.000,00 TL**. |
| `M09B-03` | Cari Hesaplar’da tekil parça alımı yap. Tedarikçiyi ve ürün kartını seç. Fiziksel ve metal grama `2,500`, alış maliyetine `800,00`, alımda nakde `0` gir. **Alımı kaydet → Parçayı stokta aç**. | Stok **1**, kasa **2.000,00 TL**, tedarikçiye borç **800,00 TL**. Boş veritabanındaki ilk parça barkodu **BK-D000001**. Etiket açılabilir. |
| `M09B-04` | Hızlı Satış’ta oluşan barkodu okut veya yazıp Enter’a bas. **Müşterisiz nakit satış** seçimiyle **Satışı onayla**. Mağaza Özeti’ni açıp yenile. | Stok **0**, kasa **3.250,00 TL**, tedarikçiye borç **800,00 TL**. Özet alış **800,00 TL**, satış **1.250,00 TL**, iade **0,00 TL** gösterir. Satış detayı, kasa hareketi ve satılmış parça kaydı özetten açılır. |
| `M09B-05` | Özetin satış satırından **Satış detayı → Tam iadeyi onayla**. | Özet iade **1.250,00 TL**, stok **1**, kasa **2.000,00 TL**. Özetin iade satırından **Nakit iade** hareketi açılır. |
| `M09B-06` | Kasada **Sayılan nakit** alanına `2000,00` gir ve **Günü kapat**. Hızlı Satış’ta aynı barkodla tekrar satış dene ve uyarıdaki **Kasa ekranını aç** bağlantısını izle. | **Kapalı**, sayılan **2.000,00 TL**, fark **0,00 TL**. Satış kaydedilmez. Bağlantı ilgili şubenin kasa ekranını açar. |
| `M09B-07` | Özetten **demo-a-ek** şubesine geç ve yenile. Ardından **demo** şubesine dön. | İkinci şubede kasa açılışı ve günün işlemleri boş, stok **0**. İlk şubeye dönünce kapanış, satış, iade ve stok **1** görünür. |

Kullanıcı kabulü `M09B-01–07` **Geçti**. Kullanıcı 9 Aralık 2026’da 09C talebinde 09B manuel kabulünün geçtiğini bildirdi. Beklenen sonuç mağaza günü zincirinin tek yöneticiyle manuel olarak kabul edilmesiydi. Kanıt kullanıcı bildirimi. Komut, çıkış kodu ve süre uygulanamaz.
