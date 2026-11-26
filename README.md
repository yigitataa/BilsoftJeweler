# Bilsoft Kuyumculuk

## Demo fiyat API'si

Proje kökünde .NET SDK 10.0.404 ile çalıştır.

```sh
dotnet restore src/api/Bilsoft.Kuyumculuk.Api.csproj --locked-mode
dotnet run --project src/api/Bilsoft.Kuyumculuk.Api.csproj -c Release --no-restore --no-launch-profile -- --urls http://127.0.0.1:5080
```

Demo fiyat adresi `http://127.0.0.1:5080/api/v1/public/stores/demo/prices` başlangıçta `XAU_FINE_GRAM` için `"5050.00"` döner. Yapay kur başlangıçta bir kez teslim edilir ve 90 saniye sonra `STALE` olur. Başlangıç makası `DemoPrices__Spread`, ham kur `DemoPrices__Amount` ile ayarlanabilir. Kaynaksız senaryo için API'yi `DemoPrices__SeedEnabled=false` ile başlat.

## Demo fiyat testleri

Fiyat testleri ek NuGet paketi gerektirmeyen bir .NET konsol projesinde çalışır. API kontrolleri uygulamayı Kestrel ile yerel ve dinamik bir portta başlatır. Her örnek kendi saatini ve süreç belleğindeki fiyat durumunu kullanır.

```sh
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet run --project tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
```

Tek bir örnek için `-- 'U-05[90s]'` ekle. Koşu kayıtları [demo fiyat doğrulaması](docs/verification/prices/README.md) altında yer alır.
