# 03 · Oturum, şube seçimi ve makas yönetimi

## İşlev sözleşmeleri

| İşlev | Girdi | Çıktı ve hata davranışı | Test |
| --- | --- | --- | --- |
| [OIDC giriş, oturum ve çıkış](../../src/web/lib/panel-auth.ts) · [Panel oturumu](../../src/web/app/panel/panel-session.tsx) · [JWT doğrulaması](../../src/api/ApiApplication.cs) | Sağlayıcı geri dönüşündeki tek kullanımlık kod ve state, sunucuda PKCE doğrulayıcısı, JWT erişim belirteci | API JWT'yi doğruladığında HttpOnly oturum çerezi yazılır. Geçersiz giriş reddedilir. Çıkış çerezi siler ve açık panel sekmelerini bilgilendirir. Süre dolduğunda özel içerik kaldırılır ve aynı panel yoluna dönen yeni giriş sunulur. Ulaşım hatası yeniden deneme verir. | `P03-SESSION`, `P03-EXPIRY`, `P03-PRODUCTION`, `AUTH-LIVE-01` |
| [Şube listeleme HTTP ucu](../../src/api/Pricing/BranchEndpoints.cs) · [PostgreSQL sorgusu](../../src/api/Pricing/PostgresPriceStore.cs) · [Seçici](../../src/web/app/panel/panel-session.tsx) | Doğrulanmış JWT `sub`, işlem kapsamındaki PostgreSQL üyeliği ve kullanıcı seçimi | Üye olunan şubelerin kimliği, kamu slug'ı ve makas yönetim izni döner. Üyelik yoksa boş liste, doğrulanmış oturum yoksa 401, depo erişim hatasında 503. Şube değişiminde eski fiyat, kural, taslak ve bekleyen istekler temizlenir. | `P03-BRANCHES`, `AUTH-03` |
| [Makas yönetimi](../../src/web/app/panel/fiyatlar/price-rule.tsx) · [Web geçidi](../../src/web/app/api/panel/branches/%5BbranchId%5D/price-rule/route.ts) · [Kural API'si](../../src/api/Pricing/PriceRuleEndpoints.cs) | Üye şube kimliği. Yazmak için mevcut `expectedVersion` ve girilen makas oranı. | Okuma, makas ve kural sürümünü verir. Yetkili yazım yeni sürümü verir ve yayını yeniler. API yetkisiz şube veya işlem için 404, eski sürüm için 409, taze kur yoksa 422 döner. Çakışmada taslak korunur, güncel kural yüklendikten sonra yeniden onay istenir. Bağlantı hatası ayrı bildirilir. | `P03-READ`, `P03-PUBLISH`, `P03-CONFLICT`, `P03-RATE[missing]`, `P03-RATE[stale]`, `P03-RATE[connection]` |

Yerel senaryolar, [test derlemesine özel JWT anahtarı](../../tests/integration/PanelAuthenticationFixture.cs) ve [geçici HTTPS sağlayıcısı](../../tests/e2e/panel_fixture.py) kullanır. Testler, ürün API'sinin JWT işleyicisini, PostgreSQL üyeliğini ve fiyat API'sini çalıştırır. Gerçek girişin Authorization Code, S256 PKCE ve state akışı için [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html) referans alındı.

## 01 ticari rol matrisi

01'de **İncele ve aşamayı belirle** çalışmasında önerilen izinler sonraki ticari modüllerin referansıdır. Her izin doğrulanmış kimliğe ve şube üyeliğine bağlıdır. Pilot onayı açıktır. 03 yalnız mevcut `can_manage_price_rule` iznini uygular.

| İşlem | İzin | Salt okuma | Stok görevlisi | Kasiyer | Şube yöneticisi |
| --- | --- | --- | --- | --- | --- |
| Ürün kartı ve etiket yönetimi | `catalog.write` | — | ✓ | — | ✓ |
| Fiziksel stok girişi | `stock.receive` | — | ✓ | — | ✓ |
| Kasa açma | `cash.open` | — | — | ✓ | ✓ |
| Satışı tamamlama | `sales.create` | — | — | ✓ | ✓ |
| İadeyi onaylama ve kaydetme | `sales.return` | — | — | — | ✓ |
| Sayımı onaylama ve kasa kapama | `cash.close` | — | — | — | ✓ |

## Otomatik koşular

Yerel ortam macOS arm64, .NET 10.0.404, Node.js 22.23.2, npm 10.9.8 ve PostgreSQL 18.6. Tarayıcı koşularında PLAYWRIGHT_CHANNEL=chrome, Playwright 1.65.1 ve Chrome 158.0.8127.91 kullanıldı. Her koşu kaydı tam komut, gerçek çıkış kodu, süre, ortam ve değişiklik kümesi SHA-256 değerini içerir.

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre (sn) | Kanıt |
| --- | --- | --- | --- | ---: | ---: | --- |
| `P03-SESSION` | Geçti | Oturumsuz erişim, geçersiz geri dönüş ve yanlış JWT hedef kitlesi reddedilir. İki sekmede çıkış. | Beş panel rotasında giriş ekranı; özel istekler 401. Geçersiz geri dönüş reddedildi. Çıkış iki sekmede doğrulandı. | 0 | 2.740 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/P03-SESSION.log>) |
| `P03-BRANCHES` | Geçti | İki işletmenin ayrı üyelik listeleri. Şube değişiminde eski özel veri silinir. | A yalnız demo ve demo-a-ek, B yalnız demo-b. URL, gövde ve seçici değişiklikleriyle özel erişim sağlanamadı. Yabancı GET/PUT 404. | 0 | 3.658 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/P03-BRANCHES.log>) |
| `P03-READ` | Geçti | Salt okuma üyesi kuralı görür, yazım reddedilir. | %1/v1 gösterildi. Yazım 404, kalıcı satırlar aynı. | 0 | 2.755 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/P03-READ.log>) |
| `P03-PUBLISH` | Geçti | %2,5/v2 yalnız A şubesinin paneline, kamu API'sine, TV ve vitrinine yansır. | A ekranlarında 5125.00/v2, B ekranlarında 6120.00/v1. Aynı kur snapshot'ı ve yalnız şube 1 için bir denetim olayı. | 0 | 8.494 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/P03-PUBLISH.log>) |
| `P03-CONFLICT` | Geçti | Eski expectedVersion 409, taslak korunur ve yeni sürüm için onay istenir. | 409 sonrası %4 korundu. Güncel %2/v2 yüklendi. Yeniden onay %4/v3 yazdı. | 0 | 3.259 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/P03-CONFLICT.log>) |
| `P03-RATE[missing]` | Geçti | Yayın yoksa UNAVAILABLE, makas değişiminde 422. | UNAVAILABLE ve 422. Taze kur uyarısı, %3/v1 ve %7 taslak. | 0 | 2.528 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/P03-RATE[missing].log>) |
| `P03-RATE[stale]` | Geçti | 91 sn yaşındaki yayın STALE, makas değişiminde 422. | STALE ve 422. Taze kur uyarısı, %3/v1 ve %7 taslak. | 0 | 2.730 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/P03-RATE[stale].log>) |
| `P03-RATE[connection]` | Geçti | Bağlantı hatası ayrı görünür. | İstek kesildi. Hizmete ulaşılamadı mesajı ve %7 taslak kaldı. | 0 | 2.765 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/P03-RATE[connection].log>) |
| `P03-EXPIRY` | Geçti | Kısa oturum özel veriyi kaldırır. Yeni giriş aynı sayfayı açar. | 8 sn JWT dolmadan 200, dolduktan sonra API ve web 401. Yeni giriş Fiyatlar'a döndü. | 0 | 10.289 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/P03-EXPIRY.log>) |
| `P03-PRODUCTION` | Geçti | Üretim derlemesi test kimliğine oturum vermez. | Gerçek sağlayıcısı yapılandırılmamış Production API, fixture JWT ve eski test başlığını 401 ile reddetti. Panel çerez oluşturmadı. | 0 | 2.641 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/P03-PRODUCTION.log>) |
| `MANUAL-SETUP-03` | Geçti | 3003 ve 5083 hazır. İki sentetik fiyat ile kursuz şube doğrulanır. | İki sunucuda A 5050.00/FRESH, B 6120.00/FRESH, ek şube UNAVAILABLE. Ctrl+C ile ortam kapandı. | 0 | 1.944 | [Koşu](<../../artifacts/panel-03/final-attempt-2/logs/MANUAL-SETUP-03.log>) |

### Regresyonlar ve önceki denemeler

Derleme, .NET birim ve demo API, PostgreSQL ve yetki, kamu ekranları, kontrollü GoldAPI ve 02 panel regresyonlarının kimlikleri ve her örneğin ham gözlemi koşu kayıtlarında yer alır. [Tam regresyon dizini](../../artifacts/panel-03/final-attempt-1/index.json) · [Son web derlemesi ve yeniden doğrulama](../../artifacts/panel-03/final-attempt-2/index.json).

Depo sınırı ve yerel kanıt bağlantıları kapanışta doğrulandı. [Kapanış kontrolleri](../../artifacts/panel-03/closure-attempt-1/index.json).

İlk P03-SESSION denemesi sandbox localhost soket açılışına izin vermediği için **Bloke** (ham koşucu durumu Kaldı, çıkış 1, 0.048 sn). Daha sonraki oturum ve işlev koşuları geçti. [Sandbox kaydı](../../artifacts/panel-03/sandbox-attempt-1/logs/P03-SESSION.log) · [İlk oturum doğrulaması](../../artifacts/panel-03/panel-attempt-1/index.json) · [İlk işlev doğrulaması](../../artifacts/panel-03/functional-attempt-1/index.json).

## Açık kabuller

| Kimlik | Durum | Beklenen ve gözlenen | Koşu |
| --- | --- | --- | --- |
| `AUTH-LIVE-01` | Bloke | Gerçek sağlayıcıyla giriş, A/B şube üyeliği, salt okuma ve süresi dolmuş oturum doğrulanmalı. HTTPS issuer, API hedef kitlesi, kayıtlı panel OIDC istemcisi ve bu rollere bağlı test hesapları eksik. Yerel yapılandırmada yetki ve hedef kitle ayarları boş. | Tam komut, çıkış kodu ve süre uygulanamaz. [Önceki kayıt](authorization/README.md#gerçek-oturum-kabulü) |
| 02 manuel kabul | Çalıştırılmadı | Hızlı Satış, Stok, Kasa, Fiyatlar, TV, vitrin ve ana sayfa kullanıcı kabulü açık. | Gözlem, komut, çıkış kodu ve süre uygulanamaz. [02 kabul kaydı](../../artifacts/panel-02/README.md#manuel-kabul) |
| 03 manuel kabul | Çalıştırılmadı | Kullanıcı aşağıdaki adımları doğrular. | Gözlem, komut, çıkış kodu ve süre uygulanamaz. |

## Manuel kabul

Komutlar macOS'ta Chrome ve PostgreSQL 18 araçlarıyla çalışır. Geçici ortam ayrı PostgreSQL kümesi, HTTPS test sağlayıcısı ve üretim Next.js derlemesini açar. Web 127.0.0.1:3000 ve API 127.0.0.1:5080 üzerinde açılır. Başlatıcı önce port sahipliğini denetler. Önceki Bilsoft sürecini kapatır ve portun boşalmasını bekler. Başka bir uygulama portu kullanıyorsa çakışmayı bildirir. `demo` ve `demo-b` için sırasıyla 5000 ve 6000 TL sentetik ham kuru 35 saniyede bir yeniler. `demo-a-ek` için kur göndermez. Terminal 2'yi `Ctrl+C` ile kapatınca geçici kayıtlar silinir.

**Terminal 1 · Derleme**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web run build
```

**Terminal 2 · Geçici test ortamı**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual
```

**Terminal 3 · Ayrı Chrome oturumu**

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
node src/web/node_modules/playwright/cli.js open --channel chrome --ignore-https-errors http://127.0.0.1:3000/panel/fiyatlar
```

Bu Chrome oturumu geçici sağlayıcının kendinden imzalı HTTPS sertifikasını kabul eder.

| Sağlayıcıda seçilecek hesap | Şube ve izin |
| --- | --- |
| A · Makas yöneticisi | `demo` ve `demo-a-ek`, makas okuma/yazma |
| A · Salt okuma | `demo`, makas okuma |
| B · Makas yöneticisi | `demo-b`, makas okuma/yazma |
| A · Kısa oturum | `demo`, makas okuma/yazma, 20 saniyelik JWT |
| Şube üyeliği olmayan hesap | Boş şube listesi |

| Kimlik | Yapılacak işlem | Beklenen sonuç |
| --- | --- | --- |
| `M03-01` | [Fiyatlar panelini](http://127.0.0.1:3000/panel/fiyatlar) oturumsuz aç. **Giriş yap** ile **A · Makas yöneticisi** hesabını seç. | Önce yalnız giriş görünür. Girişten sonra şube listesi `demo` ve `demo-a-ek`. `demo` fiyatı 5.050,00 TL, makas %1, kural sürümü 1. |
| `M03-02` | Makas kutusuna `8` yaz ve kaydetmeden `demo-a-ek` şubesine geç. | Taslak ve eski şubenin fiyatı temizlenir. Yeni şube %3, kural sürümü 1, fiyat `UNAVAILABLE`. |
| `M03-03` | `demo-a-ek` şubesinde `7` girip kaydet. | **Taze kur yok** mesajı, %3/sürüm 1 ve kutuda `7`. |
| `M03-04` | `demo` şubesine dön. [A TV](http://127.0.0.1:3000/tv/demo), [A vitrin](http://127.0.0.1:3000/vitrin/demo), [B TV](http://127.0.0.1:3000/tv/demo-b) ve [B vitrin](http://127.0.0.1:3000/vitrin/demo-b) adreslerini yeni sekmelerde aç. **Fiyatlar** sekmesinde `2,5` kaydet. | Panel %2,5 ve kural sürümü 2 gösterir. [A kamu API'si](http://127.0.0.1:5080/api/v1/public/stores/demo/prices), A TV ve A vitrin en geç sonraki sorgu turunda 5125.00 gösterir. [B kamu API'si](http://127.0.0.1:5080/api/v1/public/stores/demo-b/prices), B TV ve B vitrin 6120.00 gösterir. Sentetik kur yenilendiğinde yayın sürümü ayrıca ilerleyebilir. |
| `M03-05` | Aynı Chrome oturumunda Fiyatlar sayfasını ikinci sekmede aç. İki sekmede de kural sürümü 2 görünürken birinci sekmede `3` kaydet. İkinci sekmede `4` kaydet. **Güncel kuralı yükle** ve **Onayla ve kaydet** adımlarını uygula. | İkinci sekmede çakışma mesajı ve kutuda `4`. Yenileme %3/sürüm 3 gösterir ve `4` kalır. Yeniden onaydan sonra %4/sürüm 4. |
| `M03-06` | `demo` kuralı görünürken Chrome DevTools → Network → Offline seç. Makası `5` olarak kaydet, sonra ağı geri aç. | Makas kuralı hizmetine ulaşılamadığı bildirilir. Taslak `5`, kural %4/sürüm 4 kalır. |
| `M03-07` | Çıkış yap, **A · Salt okuma** hesabıyla giriş yap. Ardından tekrar çıkıp **B · Makas yöneticisi** hesabıyla giriş yap. | Çıkış diğer açık panel sekmelerinde de özel içeriği kaldırır. Salt okuma yalnız `demo` ve %4/sürüm 4 görür. B yalnız `demo-b` ve %2/sürüm 1 görür. |
| `M03-08` | B hesabıyla giriş yapılmışken [A özel kural yolunu](http://127.0.0.1:3000/api/panel/branches/1/price-rule) ayrı sekmede aç. | HTTP 404. [B özel kural yolu](http://127.0.0.1:3000/api/panel/branches/2/price-rule) erişilebilir. |
| `M03-09` | Çıkış yap. **A · Kısa oturum** ile giriş yapıp yaklaşık 20 saniye Fiyatlar sayfasında kal. **Yeniden giriş yap** seçeneğiyle yeniden giriş yap. | Süre dolduğunda özel veri ve şube seçici kapanır. Yeniden giriş aynı Fiyatlar sayfasını açar. |
