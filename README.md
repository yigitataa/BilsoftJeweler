# Bilsoft Kuyumculuk

## Fiyat API’sini çalıştırma

Proje kökünde .NET SDK 10.0.404 ile derle.

```sh
dotnet restore src/api/Bilsoft.Kuyumculuk.Api.csproj --locked-mode
dotnet build src/api/Bilsoft.Kuyumculuk.Api.csproj -c Release --no-restore
```

Aşağıdaki PostgreSQL adımlarını uygulayıp `ConnectionStrings__Pricing` değişkenini ayarladıktan sonra API’yi başlat.

```sh
dotnet run --project src/api/Bilsoft.Kuyumculuk.Api.csproj -c Release --no-build --no-launch-profile -- --urls http://127.0.0.1:5080
```

- `GET /health/live` API süreci çalışırken HTTP 200 ve `{"status":"ok"}` döner.
- `GET /health/ready` PostgreSQL bağlantısı, fiyat şeması ve uygulama izinleri hazırsa HTTP 200, diğer durumlarda HTTP 503 döner.

## PostgreSQL fiyat akışı

PostgreSQL yöneticisiyle, proje kökünden rolleri bir kez oluştur. Örnekteki `bilsoft_pricing` boş ve bu uygulamaya ayrılmış bir veritabanıdır. Yerel PostgreSQL kimlik doğrulama ayarların gerektiriyorsa bağlantı seçeneklerini ve rol kimlik bilgilerini kendi ortamından ver.

```sh
psql -X -d postgres -f db/roles.sql
createdb --owner=bilsoft_migration bilsoft_pricing
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/migrations/001_pricing.sql
psql -X -U bilsoft_migration -d bilsoft_pricing -f db/fixtures/001_synthetic_branches.sql
```

Son komut iki yapay işletme, `demo` ve `demo-b` şubeleri ve şube başına bir başlangıç kuralı yükler. API ve operatör komutları `ConnectionStrings__Pricing` ortam değişkeninden `bilsoft_app` bağlantısını alır. Npgsql bağlantı seçeneklerinden `Host`, `Database` ve `Username=bilsoft_app` değerlerini ayarla. Gerekiyorsa şifreyi ortamın gizli bilgi deposundan sağla. Şemanın sahibi migration rolüdür. Özel fiyat satırlarında şube kapsamı transaction sonunda temizlenir.

API çalışırken ayrı bir terminalde, aynı bağlantı ayarıyla yapay has gram kurunu teslim et ve ilk kuralı değiştir.

```sh
dotnet src/api/bin/Release/net10.0/Bilsoft.Kuyumculuk.Api.dll pricing rate a0000000-0000-4000-8000-000000000001 1 5000 "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
dotnet src/api/bin/Release/net10.0/Bilsoft.Kuyumculuk.Api.dll pricing rule a0000000-0000-4000-8000-000000000001 1 1 0.02
curl -fsS http://127.0.0.1:5080/api/v1/public/stores/demo/prices
```

`rate` işletme UUID’si, şube kimliği, pozitif ham tutar ve ISO-8601 gözlem zamanı alır. Geçerli bir teslim yeni snapshot ve güncel yayın yazar. Yinelenen, daha eski veya gelecekteki gözlem ve hesaplanamayan tutar reddedilir. Kamu fiyat adresi bilinen şube için 200 döner. Kur oluşmadan durum `UNAVAILABLE`, kaynak zamanı 90 saniyeye ulaşınca `STALE` olur. Bilinmeyen slug 404, DB erişim hatası 503 döner.

`rule` işletme UUID’si, şube kimliği, beklenen kural sürümü ve ondalık makas oranı alır. Şube için işlem kilidi alınır ve kural sürümü doğrulanır. Makas değişiyorsa ve taze kur varsa aynı transaction içinde sırasıyla yeni kural sürümü eklenir, kur snapshot’ı korunarak güncel yayın güncellenir, sonra önceki/yeni kural ve yayın sürümüyle denetim kaydı eklenir. Her üç yazım başarıyla tamamlandığında commit yapılır. Bir yazım hata verirse transaction geri alınır.

Komutlar JSON olarak durum, kural sürümü ve yayın sürümü döndürür. Başarı ve aynı makas için çıkış kodu `0`, yanlış biçim için `2`, beklenen sürüm çakışması için `3`, bulunamayan kapsam, geçersiz veri veya taze kur eksikliği için `4`, veritabanı veya sayısal işlem hatası için `1` kullanılır. Yazımlar operatör komutlarıyla yürütülür.

`initdb`, `pg_ctl`, `psql`, Python 3 ve Release API derlemesiyle her gerçek DB senaryosu ayrı bir yerel test kümesinde çalıştırılabilir.

```sh
(
  for case in DB-01 DB-02 DB-03 DB-04 DB-05 S-02; do
    python3 tests/integration/postgres_pricing.py "$case" || exit
  done
)
```

Koşu kayıtları [PostgreSQL doğrulaması](docs/verification/postgres/README.md) altında yer alır.

## Demo fiyat testleri

Fiyat regresyonları bir .NET konsol projesinde çalışır. API kontrolleri Kestrel’i dinamik bir yerel portta ve `Testing` ortamında başlatır. Her örnek kendi saatini ve süreç belleğindeki fiyat durumunu kullanır.

```sh
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet run --project tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
```

Tek bir örnek için `-- 'U-05[90s]'` ekle. Koşu kayıtları [demo fiyat doğrulaması](docs/verification/prices/README.md) altında yer alır.
