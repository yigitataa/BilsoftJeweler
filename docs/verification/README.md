# İskelet doğrulaması · 26 Kasım 2026

macOS 15.8.3 arm64 üzerinde çalıştırıldı. Git tabanı `bb04c4092338b3d4f6546cbe3c9fa13d0d4c8c5a`. S-01 için tabana iskelet dosyaları eklenerek Git çalışma alanı dışında bir geçici kopya oluşturuldu. Depo dizinine, derleme önbelleğine veya kurulu bağımlılıklara ihtiyaç duymadan başlayan bu kopyadaki uygulama ve test dosyaları son çalışma alanıyla `cmp` kullanılarak karşılaştırıldı. npm kurulumu boş paket önbelleğiyle yapıldı. API, web ve deneme PostgreSQL süreçleri koşu sonunda kapatıldı.

| Kimlik | Durum | Beklenen | Gözlenen | Kanıt |
| --- | --- | --- | --- | --- |
| ENV-01 | Geçti | Git sürümü okunur | 2.39.5 (Apple Git-154) | [Ortam](env.log) |
| ENV-02 | Geçti | Git kökü proje klasörüdür | `/Users/yigitata/Desktop/BilsoftKuyumculuk`. Üst dizinin kökü `/Users/yigitata`. | [Ortam](env.log) |
| ENV-03 | Geçti | Node.js 22.23.2 | `v22.23.2` | [Ortam](env.log) |
| ENV-04 | Geçti | npm 10.9.8 | `10.9.8` | [Ortam](env.log) |
| ENV-05 | Geçti | .NET SDK 10.0.404 ve ASP.NET Core 10 | 10.0.404 ve 10.0.15 | [Ortam](env.log) |
| ENV-06 | Bloke | Docker yolu ve sürümü okunur | `command -v docker` çıkış 1, çıktı yok | [Ortam](env.log) |
| ENV-07 | Geçti | PostgreSQL istemci sürümü okunur | PostgreSQL 18.6 (Homebrew) | [Ortam](env.log) |
| ENV-08 | Geçti | PostgreSQL bağlantısı ile API ve web derlemesi | Geçici PostgreSQL örneği `SELECT 1` için bir satır döndürdü. İki Release/üretim derlemesi başarılı. Varsayılan `127.0.0.1:5432` denemesi Bloke, çıkış 2. | [Geçici DB](ENV-08.postgres.log), [varsayılan adres](env.log), [API derlemesi](S-01.api-build.log), [web derlemesi](S-01.web-build.log) |
| S-01 | Geçti | Kilitli kurulum, iki derleme ve iki HTTP giriş noktası | `npm ci` 30 paket kurdu. .NET kilitli geri yükleme ve iki derleme başarılı. Her iki servis HTTP 200 döndürdü. Beş HTTP testi geçti. | [Ortam dosyası](S-01.env-copy.log), [NuGet](S-01.api-restore.log), [npm](S-01.web-install.log), [API derlemesi](S-01.api-build.log), [web derlemesi](S-01.web-build.log), [API süreci](S-01.api-start.log), [web süreci](S-01.web-start.log), [TAP](S-01.http.log) |

## S-01 HTTP örnekleri

Tek koşu komutu `node --test tests/integration/live.test.mjs tests/e2e/home.test.mjs`. Çıkış 0, toplam süre 0,167 saniye. Her örneğin süre ve sonucu [TAP kaydında](S-01.http.log) yer alır.

| Kimlik | Durum | Beklenen | Gözlenen |
| --- | --- | --- | --- |
| S-01[api-live] | Geçti | `GET /health/live` HTTP 200 ve JSON | HTTP 200, `{"status":"ok"}` |
| S-01[api-method] | Geçti | `POST /health/live` HTTP 405 | HTTP 405 |
| S-01[api-missing] | Geçti | `GET /health/ready` HTTP 404 | HTTP 404 |
| S-01[web-home] | Geçti | `GET /` HTTP 200, Türkçe HTML ve proje başlığı | HTTP 200, `lang="tr"`, başlık ve h1 `Bilsoft Kuyumculuk` |
| S-01[web-missing] | Geçti | `GET /bilinmeyen` HTTP 404 | HTTP 404 |

## Önceki denemeler

- ENV-08 PostgreSQL başlangıcı ilk denemede paylaşımlı bellek izni nedeniyle Bloke oldu. Tekrar koşusu geçici bir Unix soketinden başarılı oldu. [İlk koşu](ENV-08.postgres-attempt1.log) · [Tekrar](ENV-08.postgres.log)
- S-01 kilitli geri yükleme ve npm kurulumu ilk denemede çıktı üretti. Kayıt sarmalayıcısı ayrılmış bir kabuk değişkeni nedeniyle çıkış 1 ile bitti. Tekrarlar bağımlılık komutlarının çıkış 0 değerini kaydetti. [İlk NuGet](S-01.api-restore-attempt1.log) · [Tekrar NuGet](S-01.api-restore.log) · [İlk npm](S-01.web-install-attempt1.log) · [Tekrar npm](S-01.web-install.log)
- İlk web derlemesi geçti ve Next.js geliştirme varsayılanı olarak `allowJs` ekledi. `allowJs: false` sabitlendikten sonra derleme yapılandırma dosyasını değiştirmeden geçti. [İlk derleme](S-01.web-build-attempt1.log) · [Tekrar](S-01.web-build.log)
- İlk süreç denemesinde web soket açamadı, API süre sınırında HTTP 200 vermedi ve beş HTTP testi Çalıştırılmadı. Yerel port erişimiyle tekrar başarılı oldu. Başarılı web sürecinin 143 çıkışı, HTTP testleri tamamlandıktan sonraki kontrollü SIGTERM kapanışına aittir. [İlk API](S-01.api-start-attempt1.log) · [İlk web](S-01.web-start-attempt1.log) · [Tekrar API](S-01.api-start.log) · [Tekrar web](S-01.web-start.log) · [HTTP testleri](S-01.http.log)
