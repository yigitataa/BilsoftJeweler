# Yönetim API'si ve şube izolasyonu doğrulaması

1 Aralık 2026 koşuları macOS 15.8.3 arm64, .NET SDK 10.0.404, PostgreSQL 18.6 ve Python 3.9.6 ile yapıldı. Her PostgreSQL senaryosu geçici bir yerel kümede çalıştı. Kestrel ve izolasyon sorguları `bilsoft_app` kullandı. Kalıcı satırlar ayrı bir bağlantıdan `bilsoft_migration` ile karşılaştırıldı. Gerçek erişim belirteci gerektiren kabul işi aşağıda açık. Test kullanıcıları ve `X-Test-Subject` işleyicisi test uygulamasında tanımlı. [Girdi dosyalarının SHA-256 listesi](inputs-d327ba10653e.sha256)

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış / süre | Kanıt |
|---|---|---|---|---|---|
| AUTH-01 | Geçti | Oturumsuz GET ve PUT 401. Üretim hostunda test başlığı oturum açmaz. | İki hostta da GET ve PUT 401. Kural, yayın ve denetim satırları önceki değerleriyle eşleşti. | 0 / 1,779 sn | [Koşu](AUTH-01.attempt-1.log) |
| AUTH-02 | Geçti | A ve B kendi kuralını okur. A, B'nin özel kuralını okuyamaz veya yazamaz. Salt okuma üyeliği yazamaz. | Kendi okumaları 200, B hedefli GET ve PUT gövdesiz 404, salt okuma üyesinin PUT isteği 404. Reddedilen istekler kalıcı satırları değiştirmedi. | 0 / 1,752 sn | [Koşu](AUTH-02.attempt-1.log) |
| AUTH-03, ilk deneme | Bloke | Gerçek uygulama rolünde bağlantı yeniden kullanımını doğrula. | Sandbox PostgreSQL'in `shmget` çağrısını reddetti. `initdb` çıkışı 1. | 77 / 0,696 sn | [İlk koşu](AUTH-03.attempt-1.log) |
| AUTH-03, ikinci deneme | Geçti | `bilsoft_app` kapsam dışını okuyamaz veya yazamaz. Commit ve rollback sonrası aynı bağlantıda bağlam boş. | Npgsql havuzunda `No Reset On Close` açıkken commit ve rollback sonrası aynı PostgreSQL PID'si görüldü. Bağlamsız özel sorgular 0 satır, yasak yazımlar SQLSTATE 42501 döndürdü. | 0 / 1,581 sn | [İkinci koşu](AUTH-03.attempt-2.log) |
| AUTH-04 | Geçti | İki şubenin kamu yanıtı sözleşmedeki alanlarla sınırlı. | Her iki JSON yanıtında 2 üst alan ve 9 fiyat alanı var. `demo` 5050.00, `demo-b` 6120.00 döndürdü. | 0 / 1,549 sn | [Koşu](AUTH-04.attempt-1.log) |
| API-03 | Geçti | Yetkili PUT kuralı ve yayını birer sürüm ilerletir, bir denetim satırı yazar. | 200, kural ve yayın 1 → 2, tutar 5050.00 → 5100.00. Kur zamanları ve B yayını korundu, bir denetim satırı eklendi. | 0 / 1,546 sn | [Koşu](API-03.attempt-1.log) |
| API-03[no-fresh-rate] | Geçti | Kur yokken 422 ve kalıcı satırlar aynı. | 422 `no_fresh_rate`, kamu fiyatı `UNAVAILABLE`. Kural, yayın ve denetim satırları eşleşti. | 0 / 1,162 sn | [Koşu](API-03%5Bno-fresh-rate%5D.attempt-1.log) |
| API-03[missing-spread] | Geçti | Makas eksikken 400 ve kalıcı satırlar aynı. | 400 `invalid_request`. Kural, yayın ve denetim satırları eşleşti. | 0 / 1,282 sn | [Koşu](API-03%5Bmissing-spread%5D.attempt-1.log) |
| API-04 | Geçti | Yetkili eski sürüm yazımı 409. Yayın ve kalıcı satırlar aynı. | 409 `conflict`, kural ve yayın sürümü 2. Kural, yayın ve denetim satırları eşleşti. Kamu yayını 5100.00 ve sürüm 2 kaldı. | 0 / 1,373 sn | [Koşu](API-04.attempt-1.log) |

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış / süre | Kanıt |
|---|---|---|---|---|---|
| restore | Geçti | Kilitli paket sürümleri geri yüklenir. | API ve test projelerinin geri yüklemesi başarılı. | 0 / 0,540 sn | [Koşu](restore.attempt-1.log) |
| build | Geçti | API ve test hostu Release derlenir. | 0 uyarı ve 0 hata. | 0 / 42,416 sn | [Koşu](build.attempt-1.log) |
| DB-01 | Geçti | Migration ve rol ayrımı yeni şemada geçerli. | Migration rolüne ait 6 tablo. Uygulama rolü slug çözebildi. Özel işletme kimliği, DDL, denetim okuma ve kapsam dışı yazım reddedildi. | 0 / 0,951 sn | [Koşu](DB-01.attempt-1.log) |
| DB-02 | Geçti | API ve PostgreSQL yeniden başladığında kalıcı fiyat verisi korunur. | Beş fiyat tablosundaki satırlar ve iki kamu yayını eşleşti. | 0 / 2,257 sn | [Koşu](DB-02.attempt-1.log) |
| DB-03 | Geçti | Geçerli güncelleme atomik, geçersiz güncelleme etkisiz. | Başarılı yazım sürümleri artırdı. Eski sürüm, yanlış işletme, eksik veya bayat kur denemelerinde satırlar korundu. | 0 / 3,995 sn | [Koşu](DB-03.attempt-1.log) |
| DB-04 | Geçti | Aynı sürümle yarışan iki yazımdan biri kazanır. | Tek başarılı yazım ve tek çakışma. Yayın sürümü 2 ve denetim adedi 1. | 0 / 1,360 sn | [Koşu](DB-04.attempt-1.log) |
| DB-05 | Geçti | Denetim yazımı hatası kuralı ve yayını geri alır. | Kontrollü SQLSTATE 23514 sonrası tüm fiyat satırları aynı. Tetikleyici kaldırılınca tekrar başarılı. | 0 / 1,954 sn | [Koşu](DB-05.attempt-1.log) |
| S-02 | Geçti | Hazırlık DB ve yetkileri yansıtır, canlılık süreç erişimini gösterir. | Canlılık 200 kaldı. Migration, izin ve DB kesintisi hazırlıkta 503, toparlanma 200 verdi. | 0 / 1,385 sn | [Koşu](S-02.attempt-1.log) |
| U-01–08, API-01–02 | Geçti | Fiyat hesabı, kaynak yaşı ve kamu API regresyonu geçer. | 22 örnek geçti. Parametreler, beklentiler, gözlemler ve örnek süreleri koşu kaydında. | 0 / 0,491 sn | [Koşu](regression.attempt-1.log) |

## İşlevler

- `GET /api/v1/admin/branches/{branchId}/price-rule` doğrulanmış oturum ve şube kimliğinden `ruleVersion` ile `spread` döndürür. Oturum eksikse 401, üyelik veya kayıt yoksa 404, DB erişimi yoksa 503 döner. [Uç nokta](../../../src/api/Pricing/PriceRuleEndpoints.cs#L15), [AUTH-01](AUTH-01.attempt-1.log), [AUTH-02](AUTH-02.attempt-1.log)
- Aynı adresteki `PUT`, `expectedVersion` ve `spread` alır, şube yazım yetkisini denetler ve başarılı işlemde durum, kural sürümü ve yayın sürümü döndürür. Oturum eksikse 401, yetki yoksa 404, eski sürümde 409, eksik alanlarda 400, taze kur veya geçerli hesap yoksa 422 ve DB erişimi yoksa 503 döner. İşlem tamamlanmadan oluşan veritabanı hatası üç yazımı da geri alır. [Uç nokta](../../../src/api/Pricing/PriceRuleEndpoints.cs#L40), [Yazım işlemi](../../../src/api/Pricing/PostgresPriceStore.cs#L78), [API-03](API-03.attempt-1.log), [API-04](API-04.attempt-1.log), [DB-05](DB-05.attempt-1.log)
- Üyelik denetimi doğrulanmış `sub`, şube kimliği ve istenen erişim türünü alır. Üyelik eşleşmezse işleme devam etmez. RLS, istemci kimliğini ve şubeyi transaction süresince kullanır. Kamu slug çözümü şube kimliğini bulabilir. İşletme UUID'sine toplu erişim `bilsoft_app` için kapalıdır. Yerel operatör, verilen işletme UUID'si ile şube kimliğinin eşleşmesini bir boole sonucuyla denetler. [Üyelik sorgusu](../../../src/api/Pricing/PostgresPriceStore.cs#L194), [Migration](../../../db/migrations/002_branch_authorization.sql), [AUTH-03](AUTH-03.attempt-2.log), [AUTH-04](AUTH-04.attempt-1.log), [DB-01](DB-01.attempt-1.log)

## Gerçek oturum kabulü

**AUTH-LIVE-01 · Bloke.** Gerçek kimlik sağlayıcısının HTTPS adresi, API hedef kitlesi ve A/B işletmelerine bağlanacak test hesapları gerekli. İmzalı erişim belirteciyle `sub` eşlemesini doğrula. A ve B kendi kuralını okuyabilmeli, A'nın B'ye erişimi 404 ve yetkili eski sürüm yazımı 409 dönmeli. Süresi geçmiş, geçersiz veya başka hedef kitleye ait belirteç 401 almalı. Her reddin ardından kural, yayın ve denetim satırları eşleşmeli. Gerçek oturumla gözlem alınamadı. Komut, çıkış kodu ve süre uygulanamaz. [JWT yapılandırması](../../../src/api/ApiApplication.cs#L13)
