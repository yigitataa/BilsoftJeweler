# Kasa sayım farkında ikinci onay

**Kasa → Nakit sayımı → Günü kapat** seçildiğinde beklenen ve sayılan nakit eşitse kasa kapanır. Fark varsa pencere iki tutarı ve işaretli farkı gösterir. **Vazgeç** veya Escape kasayı açık bırakır. **Farkı onayla ve kapat** aynı sayım üzerinden kapanışı kaydeder. Ekrandaki fark kapalı gün kaydında ve gün yeniden açılırsa önceki kapanışlar tablosunda görünür.

| İşlev | Girdi | Çıktı ve hata davranışı | Doğrulama |
| --- | --- | --- | --- |
| [Kasa kapanışı](../../src/api/Cash/CashStore.cs) · [API](../../src/api/Cash/CashEndpoints.cs) | Şube, kasa günü, sayılan nakit, yeniden açılış sürümü ve fark varsa API’nin verdiği onay değeri. | İlk fark isteği 409 ile işaretli farkı ve onay değerini döndürür. İkinci onay güncel toplam, hareket sayısı, gün sürümü ve kullanıcıyla eşleşirse 200. Değişiklik yeni onay gerektirir. Geçersiz biçim 400, yetkisiz kullanıcı 403, şube dışı 404. İki eşzamanlı onaydan yalnız biri kapanır. Kapanışta hareket eklenmez. | `C15-CONFIRM[shortage,1990TRY]`, `C05-CLOSE[parallel]`, `C05-RACE[*]` |
| [Uyarı penceresi ve kapanış geçmişi](../../src/web/app/panel/kasa/cash-register.tsx) | Panelde sayılan TL ve kullanıcının seçimi. | Beklenen, sayılan ve fark görünür. Vazgeçilirse kasa açık kalır. İkinci onaydan sonra kapalı kasa farkı göstermeye devam eder. Yeniden açılırsa eski kapanışın beklenen ve sayılan tutarı geçmişte kalır. | `PANEL-CASH[1366x768]`, `PANEL-CASH[1920x1080]`, `C11-REOPEN[parallel]` |
| [015 migration](../../db/migrations/015_cash_count_confirmation.sql) | Boş kurulumda 001–015 zinciri. Mevcut kurulumda 014 üzerine 015. | Kapanış ve yeniden açılış geçmişi, sayımı ve beklenen tutarı bağımsız saklar. Eski kapanışlar özgün tutarlarıyla okunur. | `C15-CONFIRM[shortage,1990TRY]`, `C15-MIGRATION[existing,surplus]` |

## Otomatik doğrulama

| Kontrol | Durum | Beklenen ve gözlenen | Kanıt |
| --- | --- | --- | --- |
| 19 PostgreSQL kasa kontrolü | Geçti | Eksik/fazla sayım, eski veya eşzamanlı onay, mevcut şema, yeniden açılış geçmişi, izinler, gün dönüşü ve olağan eşit sayım. | [Kasa kayıtları](../../artifacts/cash-count-confirmation/postgres-attempt-2/index.json) |
| 4 Chrome kontrolü | Geçti | İki ekran boyutunda pencere, vazgeçme, ikinci onay, −10 TL kapanış farkı, eski gün ve 11 fiş/e-belge akışı. | [Chrome kayıtları](../../artifacts/cash-count-confirmation/chrome-attempt-1/index.json) |
| 3 karma ödeme ve iade kontrolü | Geçti | Özgün döviz tutarı, tahsilat ve iade, ara hata halinde geri alma. | [Ödeme kayıtları](../../artifacts/cash-count-confirmation/payments-attempt-1/index.json) |
| API/test hostu ve web | Geçti | Derlemeler çıkış 0, API derlemesi sıfır hata ve uyarı. | [Derleme](../../artifacts/cash-count-confirmation/build-attempt-2/index.json) |

İlk iki yeni PostgreSQL kontrolü, Release test hostu güncellenmeden başladığı için önceki API yanıtını gördü ve kaldı. Derleme tamamlandıktan sonraki koşu geçti. Her denemenin tam komutu, gerçek çıkışı, ortamı, kaynak kimliği ve süresi loglarda yer alır. [İlk deneme](../../artifacts/cash-count-confirmation/postgres-attempt-1/index.json) · [Birleşik koşu kaydı](../../artifacts/cash-count-confirmation/kosular.md)

Standart portlarda devam eden 11 manuel kabulü kendi geçici veri tabanında bırakıldı. Kullanıcı kabulü çalıştırılmadı. Yerel başlatıcı yeni oturumda 015 migration’ı otomatik uygular. [11 başlatıcı komutu](panel-11.md#terminal-2--mevcut-başlatıcı)
