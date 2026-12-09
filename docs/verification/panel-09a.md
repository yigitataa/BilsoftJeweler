# 09A · İşletme Yöneticisi, davet ve rol yönetimi

Bu kayıt 009’daki önceki davranışı belgeler. [Geçerli tek yönetici sözleşmesi](tek-yonetici.md)

[JWT ve şube yetkisi](../adr/0004-kiraci-ve-yetki.md) · [Rol ve davet kararı](../adr/0007-kullanici-rolleri.md) · [Önceki fiyat yayını](panel-09.md)

## İşlev sözleşmeleri

| İşlev | Girdi | Çıktı ve hata davranışı | Test |
| --- | --- | --- | --- |
| [009 ve ilk yönetici kurulumu](../../db/migrations/009_user_access.sql) · [Kurulum komutu](../../db/bootstrap_business_admin.sql) | 008 şeması, mevcut şube üyelikleri, şema sahibinden işletme kimliği ve doğrulanmış OIDC `sub`. | Önceden etkili tüm izinler aynen taşınır. Açık ilk atama o işletmenin tüm şubelerini açar. Bilinmeyen işletme, eksik kimlik veya farklı bir mevcut yöneticiyle tekrar başlatma reddedilir. Aynı ilk yöneticiyle tekrar güvenlidir. | `A09-MIGRATION[existing]`, `A09-ADMIN` |
| [İşletme ve kullanıcı listesi](../../src/api/Access/AccessEndpoints.cs) · [Panel](../../src/web/app/panel/kullanicilar/user-directory.tsx) | Geçerli JWT ve istenen işletme. Yönetim kapsamı çağrısında işletme parametresi gerekmez. | Yönetim kapsamı yalnız etkin yönetici atamalarını listeler. Kendi işletmesinde şubeler, kullanıcılar, roller, sürüm ve durum. Yetkisi olmayan işletme 404, oturumsuz 401, depo erişimi sorununda 503. | `A09-ADMIN`, `A09-ISOLATION`, `PANEL-ROLES[*]` |
| [Davet ve kod yenileme](../../src/api/Access/AccessEndpoints.cs) · [SCIM oluşturma](../../src/api/Access/DirectoryProvisioning.cs) | Hedef e-posta, işletme yöneticisi seçimi veya şubeye göre hazır roller. Yenileme için bekleyen kullanıcı ve sürüm. | 201 ve bekleyen davet, yenilemede 200. Kod yedi gün geçerli ve tek kullanımlık. Geçersiz rol/e-posta 400, yabancı şube veya kullanıcı 404, kayıtlı e-posta/eski sürüm 409. Sağlayıcı hatasında bekleyen uygulama daveti korunur. | `A09-LIFECYCLE`, `A09-ISOLATION`, `A09-RENEW`, `A09-SCIM[*]` |
| [Davet kabulü](../../src/web/app/panel/davet/claim-invitation.tsx) · [Kimlik bağlama işlemi](../../db/migrations/009_user_access.sql) | Doğrulanmış API erişim JWT’sinin `sub`, `email`, boolean `email_verified` claim’leri ve davet kodu. | E-posta ve kod eşleşip süre geçerliyse 200, etkin kullanıcı ve şubeye özel izinler. Doğrulanmamış e-posta 403. Yanlış e-posta/kod, eski veya süresi dolmuş kod 404. Zaten bağlı üye 409. | `A09-CLAIM[*]`, `A09-LIFECYCLE`, `PANEL-ROLES[*]` |
| [Rol, şube ve erişim değişikliği](../../src/api/Access/AccessStore.cs) · [Projeksiyon ve denetim](../../db/migrations/009_user_access.sql) | Yetkili yönetici, kendi işletmesinde hedef hesap, beklenen sürüm ve yeni atamalar veya erişim kaldırma. | 200 ve yeni sürüm. Geçersiz atama 400, işletme dışı hedef 404, eski sürüm veya son etkin yönetici 409. Şube üyelikleri ve denetim kaydı aynı işlemde değişir. Erişimi kaldırılan JWT ile sonraki özel şube isteği 404. | `A09-LAST[single]`, `A09-LAST[concurrent]`, `A09-ISOLATION`, `A09-LIFECYCLE`, `PANEL-ROLES[*]` |

## Otomatik doğrulama

Tam pakette **189 kontrol Geçti**, koşu çıkışı 0. Son kaynaklarla **26 hedefli kontrol de Geçti**. [Tam paket koşusu](../../artifacts/panel-09a/full-attempt-1/index.json) PostgreSQL ve JWT örnekleri, gerçek uygulama işlevleriyle geçici veri tabanında çalıştı. SCIM örneklerinde yalnız dış HTTP taşıması değiştirildi. Chrome, izole test ortamında yönetici ve personeli ayrı çerezlerle açtı. [Tüm beklentiler, gerçek çıkışlar, süreler ve kanıtlar](../../artifacts/panel-09a/kosular.md) · [Son hedefli koşu](../../artifacts/panel-09a/delivery-attempt-1/index.json)

| Kontrol | Gözlenen |
| --- | --- |
| `A09-MIGRATION[existing]`, `A09-ADMIN` | 008 üyelik satırları ve izinleri aynen korundu. Önceden tüm işlem izinlerine sahip olan hesap yönetici olmadı. Açıkça atanan yönetici A’nın mevcut ve yeni şubelerinde tüm 14 işlem iznine sahip. |
| `A09-ISOLATION`, `A09-LIFECYCLE` | Yabancı işletmenin kullanıcısına ve şubesine yazım 404. Birleşik roller şubeye özel. Şube değişimi ve erişim kaldırma aynı JWT’nin sonraki isteğine yansıdı. Aktör ve önceki/yeni durum işleme bağlı kaydedildi. |
| `A09-LAST[single]`, `A09-LAST[concurrent]` | Son etkin yöneticiyi kaldırma ve rolünü düşürme 409. İki etkin yöneticinin eşzamanlı kendi erişimini kaldırması 200 ve 409 döndü. Bir etkin yönetici kaldı. |
| `A09-CLAIM[*]`, `A09-RENEW`, `A09-SCIM[*]` | Eksik doğrulama, metin `true`, yanlış kimlik veya kod ve süresi dolan davet üyelik açmadı. Yenilemeden sonra eski kod reddedildi. SCIM 201/403/409/500 örneklerinde uygulama üyeliği doğrulanmış JWT ve kodla açıldı. |
| `PANEL-ROLES[1366x768]`, `PANEL-ROLES[1920x1080]` | Tek yönetici seçeneğiyle mevcut modüller açıldı. Personel `demo` için kart ve parça yazdı. Makas 404, kasa yazımı 403, `demo-b` 404. Erişim kaldırılınca açık oturumla sonraki stok isteği 404. |
| `A09-PORT[3000,5080]`, `A09-READY` | Önceki Bilsoft oturumu kapandı. Yeni standart port dinleyicileri ve iki panel yolu hazır. Oturumsuz özel yönetim 401. |

[Otomatik Chrome · devre dışı personel](<../../artifacts/panel-09a/delivery-attempt-1/browser/PANEL-ROLES[1366x768]/erisim-kaldirildi.png>) · [Standart port başlatıcı kaydı](../../artifacts/panel-09a/manual-launch-attempt-1.log)

## Gerçek kimlik sağlayıcısı

`A09-LIVE[provider]` · **Bloke.** Gerçek HTTPS OIDC issuer, API hedef kitlesi, davet alıcısının doğrulanmış erişim belirteci claim’leri ve sağlayıcı dizin yetkisi bu kabul ortamında doğrulanmadı. Beklenti gerçek alıcının daveti bağlayabilmesi ve yapılandırılmışsa resmi SCIM uç yanıtıdır. Gerçek HTTP koşusu yapılmadı. Komut, çıkış kodu ve süre uygulanamaz. Kontrollü JWT ve SCIM koşuları ayrı saklanır. [Ayar önkoşulu denetimi](../../artifacts/panel-09a/launch-check-attempt-1/logs/A09-LIVE-ENV.log)

## Manuel kabul

**Terminal 1 · Derleme**

```sh
cd "/Users/yigitata/Desktop/BilsoftKuyumculuk"
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

**Terminal 2 · Temiz standart port ortamı**

```sh
cd "/Users/yigitata/Desktop/BilsoftKuyumculuk"
python3 -B tests/e2e/panel_fixture.py --manual --market --roles
```

**Terminal 3 · Yönetici oturumu**

```sh
cd "/Users/yigitata/Desktop/BilsoftKuyumculuk"
node src/web/node_modules/playwright/cli.js open --channel chrome --ignore-https-errors http://127.0.0.1:3000/panel/kullanicilar
```

**Terminal 4 · Ayrı personel oturumu**

```sh
cd "/Users/yigitata/Desktop/BilsoftKuyumculuk"
node src/web/node_modules/playwright/cli.js open --channel chrome --ignore-https-errors http://127.0.0.1:3000/panel/davet
```

Chrome komutu sentetik sağlayıcının yerel HTTPS sertifikasını kabul eder. Farklı terminallerde açılan oturumlar yönetici ve personel çerezlerini ayrı tutar. [Kullanıcılar ve Roller](http://127.0.0.1:3000/panel/kullanicilar) · [Davet kabulü](http://127.0.0.1:3000/panel/davet) · [Stok](http://127.0.0.1:3000/panel/stok) · [API hazırlığı](http://127.0.0.1:5080/health/ready)

| Kimlik | Uygulanacak adım | Beklenen |
| --- | --- | --- |
| `M09A-01` | Yönetici penceresinde **Giriş yap** → **İşletme Yöneticisi**. Şube olarak `demo` seçin. Fiyatlar, Stok, Hızlı Satış, Kasa, Cari Hesaplar ve Hurda ve Altın Kasası ekranlarını açın. | Sağlayıcıda tek hesap düğmesi İşletme Yöneticisi. Şube listesinde `demo` ve `demo-a-ek`. İşlem ekranları ve yönetim bağlantısı açılır. |
| `M09A-02` | **Kullanıcılar ve Roller** → **Kullanıcı davet et**. `personel@example.test` adresini girin, `demo` altında **Stok** ve **Salt Okuma** seçin. **Daveti oluştur** ve ekrandaki kodu kopyalayın. | Personel satırı `demo · Stok, Salt Okuma` ve **Davet bekliyor**. Tek kullanımlık kod ve bitiş tarihi görünür. |
| `M09A-03` | Personel penceresinde **Giriş yap** → **Davetli personel girişi**. `personel@example.test` ile **Davetli olarak giriş yap**. Uygulamada kodu girip **Daveti kabul et**. | Kod verilmeden önce şube erişimi yok. Kabulden sonra yalnız `demo` seçilebilir. Yönetici sayfası yenilenince personel **Aktif** görünür. |
| `M09A-04` | Personelle **Stok** → **Ürün kartı aç**. SKU `DEMO-09A-STOK`, ad **Sentetik kolye ucu**, kategori **Kolye**, **925** milyem, **1.250,00 TL**. Kaydedin. **Stok girişi** ile fiziksel ve metal ağırlığa **2,500 g** girip parçayı stoka alın. Fiyatlar ve Kasa’yı açın. | Bir ürün kartı ve bir fiziksel parça oluşur. Personel makası okuyabilir. Makas kaydetme ve kasa açma kontrolleri görünmez. `demo-b` şube seçicisinde yoktur. |
| `M09A-05` | Yönetici penceresinde personel satırındaki **Erişimi kaldır** düğmesini seçin. Personelin açık penceresini yenileyin. | Yönetici listesinde **Devre dışı**. Aynı açık oturumun sonraki özel stok isteği 404. Yenilemede **Bu hesaba bağlı şube bulunamadı.** |
| `M09A-06` | Yönetici kendi satırında **Erişimi kaldır** seçeneğini deneyebilir. | Son etkin İşletme Yöneticisi uyarısı. Yönetici **Aktif** kalır ve modülleri açmaya devam eder. |

Açık personel oturumunda, erişim kaldırıldıktan hemen sonra ve sayfayı yenilemeden önce Chrome konsolundan kontrol etmek için:

```js
await fetch("/api/panel/branches/1/inventory", { cache: "no-store" }).then(response => response.status)
```

Beklenen sonuç **404**. `demo-b` stok isteği için aynı kontrol `/api/panel/branches/2/inventory` ile yapılır ve davet sonrasında da **404** döner.

`M09A-KABUL[kullanıcı]` · **Çalıştırılmadı.** Kullanıcının manuel kabulü bekleniyor. Komut, gerçek çıkış ve süre uygulanamaz.
