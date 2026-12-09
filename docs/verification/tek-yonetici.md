# 09A · Tek İşletme Yöneticisi

`010_single_business_admin.sql` sonrasında tek atanabilir rol **İşletme Yöneticisi**. Yönetici kendi işletmesindeki mevcut ve yeni şubelerde önceki fiyat, stok, satış, iade, kasa, cari, hurda, takas ve şube yönetimi işlevlerinin tamamına erişir. Yetki geçerli JWT’nin `sub` kimliğinden ve veritabanındaki etkin atamadan gelir.

## İşlevler

| İşlev | Girdi | Çıktı ve hata davranışı | Test |
| --- | --- | --- | --- |
| [010 migration](../../db/migrations/010_single_business_admin.sql) | 009 şeması, etkin şube üyelikleri ve varsa daha önce açılmış davetler. | Etkin üyeliklerin işlem izinleri aynı kalır. Bekleyen kodlar iptal edilir, kullanılmayan kod alanları ve çoklu rol tablosu kaldırılır. Önceki denetim geçmişi korunur. | `A10-MIGRATION[issued-and-active]` |
| [Tek işletme rolü](../../src/api/Access/AccessEndpoints.cs) · [İlk atama](../../db/bootstrap_business_admin.sql) | Doğrulanmış sağlayıcı kimliği ve açıkça atanmış işletme yöneticisi. İlk atamayı şema sahibi yapar. | Kendi işletmesindeki tüm 14 mevcut işlem izni ve Kullanıcılar ekranı. Başka işletmenin şubesi veya kaydı 404. | `A10-ADMIN`, `A10-ISOLATION`, `PANEL-ROLES[*]` |
| [Mevcut kullanıcıya rol atama ve erişim kaldırma](../../src/web/app/panel/kullanicilar/user-directory.tsx) · [Yetki yazımı](../../src/api/Access/AccessStore.cs) | İşletme Yöneticisi, mevcut hesap, beklenen sürüm ve işlem. | 200 ile yeni erişim ve denetim kaydı. Yabancı işletme 404. Eski sürüm veya son etkin yöneticiyi kaldırma 409. Erişimi kaldırılmış kullanıcının aynı JWT’si bir sonraki özel şube isteğinde 404 alır. | `A10-ACCESS`, `A10-ISOLATION`, `A10-LAST[*]` |
| [Kullanıcı yönetimi geçidi](<../../src/web/app/api/panel/access/[[...resource]]/route.ts>) | Panel oturumu ve kendi işletmesindeki yönetim yolu. | Davet, kabul, yenileme ve şube bazlı çoklu rol atama yolları kaldırıldı. Eski URL’ler 404. | `A10-REMOVED`, `PANEL-ROLES[*]` |

## Otomatik doğrulama

Tam regresyonda **180 kontrol Geçti**, koşu çıkışı 0. Son derlemede **13 hedefli kontrol de Geçti**. [Tam paket](../../artifacts/single-admin/full-attempt-1/index.json) İki Chrome boyutunda tek yöneticiyle tüm modüller açıldı. Makas güncellemesi 200, kasa açma ve ürün kartı yazımı 201 verdi. Eski davet sayfası ve kabul ucu 404 verdi. PostgreSQL koşuları eski etkin üyeliklerin korunduğunu, işletme sınırını ve son yönetici kilidini doğruladı.

Standart port kontrolünde temiz veritabanında **bir etkin hesap** ve o hesabın iki şubesinde **14’er işlem izni** görüldü. [Test kimlikleri, beklentiler, gözlemler ve koşu kayıtları](../../artifacts/single-admin/kosular.md) · [Son hedefli koşu](../../artifacts/single-admin/delivery-attempt-1/index.json) · [Yerel başlatıcı](../../artifacts/single-admin/manual-launch-attempt-1.log)

## Yerel kullanım

**Terminal 1 · Derleme**

```sh
cd "/Users/yigitata/Desktop/BilsoftKuyumculuk"
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

**Terminal 2 · Standart portlarda temiz ortam**

```sh
cd "/Users/yigitata/Desktop/BilsoftKuyumculuk"
python3 -B tests/e2e/panel_fixture.py --manual --market --roles
```

**Terminal 3 · Chrome**

```sh
cd "/Users/yigitata/Desktop/BilsoftKuyumculuk"
node src/web/node_modules/playwright/cli.js open --channel chrome --ignore-https-errors http://127.0.0.1:3000/panel/kullanicilar
```

**Giriş yap → İşletme Yöneticisi**. Şube olarak `demo` seçilebilir. Kullanıcılar ekranında tek yerel hesap **Aktif · İşletme Yöneticisi** görünür. Fiyatlar, Stok, Hızlı Satış, Kasa, Cari Hesaplar ve Hurda ve Altın Kasası aynı oturumla açılır. [Kullanıcılar](http://127.0.0.1:3000/panel/kullanicilar) · [Fiyatlar](http://127.0.0.1:3000/panel/fiyatlar) · [API hazırlığı](http://127.0.0.1:5080/health/ready)

`M09A-TEK-YÖNETİCİ[kullanıcı]` · **Çalıştırılmadı.** Kullanıcının kendi oturumuyla manuel kabulü bekleniyor. Komut, gerçek çıkış ve süre uygulanamaz.
