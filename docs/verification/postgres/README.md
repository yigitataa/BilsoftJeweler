# PostgreSQL fiyat akışı doğrulaması

Koşular 1 Aralık 2026 tarihinde macOS 15.8.3 arm64, .NET SDK 10.0.404 ve PostgreSQL 18.6 ile yapıldı. Her DB senaryosu özel Unix soketi ve ayrı veri dizini kullandı. Testler API ve komutları `bilsoft_app` rolüyle çalıştırdı. Kalıcı satırlar ayrı bir `psql` bağlantısıyla sorgulandı. Koşu komutları, çıkış kodları, süreler ve değişiklik kümesi her kanıtta kayıtlıdır. [Dosya özetleri](inputs-a1b610a494ed.sha256)

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış / süre | Kanıt |
|---|---|---|---|---|---|
| DB-01 | Geçti | Boş DB’ye migration, iki yapay işletme ve rol ayrımı | Başlangıçta 0 kullanıcı tablosu, migration sonrası 5 tablo. İki işletmenin birer şubesi var. Uygulama rolünde şema oluşturma, kural geçmişini değiştirme, denetim okuma ve şubeler arası kapsam dışı yazma reddedildi. | 0 / 1,025 sn | [Koşu](DB-01.attempt-1.log) |
| DB-02 | Geçti | PostgreSQL ve API yeniden başlarken satırlar ve yayın korunur | Beş tablodaki satırlar eşleşti. `demo` 5100.00 ve yayın 2, `demo-b` 6120.00 ve yayın 1 döndü. Denetim adedi 1 kaldı. | 0 / 2,514 sn | [Koşu](DB-02.attempt-1.log) |
| DB-03 | Geçti | Taze kurla kural, yayın ve denetim birlikte kalıcı olur | Kural ve yayın 1 → 2, tutar 5050.00 → 5100.00. Snapshot zamanları korundu. Tam bir denetim satırı oluştu. Eski sürüm, geçersiz tutar, yanlış işletme ve eksik veya bayat kur reddedildi. | 0 / 4,348 sn | [Koşu](DB-03.attempt-1.log) |
| DB-04 | Geçti | Aynı beklenen sürümle yapılan iki eşzamanlı işlemden biri kazanır | Aynı PostgreSQL kilidinde iki bekleyen görüldü. Makas 0.02 `updated` ve çıkış 0, makas 0.03 `conflict` ve çıkış 3 döndü. Kural/yayın sürümü 2 ve tek denetim satırı kalıcıydı. | 0 / 1,317 sn | [Koşu](DB-04.attempt-1.log) |
| DB-05 | Geçti | Denetim öncesindeki hata tüm yazımı geri alır | Tetikleyici transaction içinde kural ve yayını 3 olarak gördü ve SQLSTATE 23514 üretti. Ayrı bağlantıda kural/yayın sürümü 2, HTTP tutarı 5100.00 ve denetim adedi 1 kaldı. Hata kaldırılınca aynı beklenen sürümle tekrar başarılı oldu ve denetim adedi 2’ye çıktı. | 0 / 2,084 sn | [Koşu](DB-05.attempt-1.log) |
| S-02 | Geçti | API canlılığı ile DB hazırlığı ayrıdır | Aynı API sürecinde canlılık 200 kaldı. Migration eksikken, gerekli izin geri alındığında ve DB kapalıyken hazırlık 503 döndü. Önkoşullar sağlanınca 200 döndü. | 0 / 1,387 sn | [Koşu](S-02.attempt-1.log) |

Fiyat regresyonunda U-01–08 ve API-01–02 kapsamındaki 22 örnek geçti. Toplu çıkış kodu 0, süre 0,506 saniye. Her parametreli örneğin kimliği, beklentisi, gözlemi ve süresi koşu kaydında yer alır. [Regresyon koşusu](regression.attempt-1.log)
