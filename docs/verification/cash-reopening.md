# Aynı iş gününde kasayı yeniden açma

İstanbul iş günü içinde kasa kapalıyken **Kasa → Kasayı yeniden aç** seçilir. Kasa son sayımdaki nakitle devam eder. Satışlar, iadeler ve kasa hareketleri aynı kasa günü kimliğine bağlı kalır. İlk açılış tutarı ve günün kart/POS toplamı korunur. Sonraki kapanışta güncel nakit yeniden sayılır.

| İşlev | Girdi | Çıktı ve hata davranışı | Doğrulama |
| --- | --- | --- | --- |
| [Yeniden açma ucu](../../src/api/Cash/CashEndpoints.cs) · [İşlem](../../src/api/Cash/CashStore.cs) | Seçili şube, bugünün kapalı kasa kimliği, ekranda görülen yeniden açma sayacı. Kasa açma ve kapatma izinleri. | 200, aynı kasa açılır ve önceki kapanış arşive yazılır. Geçersiz sayaç 400, oturumsuz 401, eksik yetki 403, başka şube veya bilinmeyen gün 404. Önceki iş günü, değişmiş sayaç veya açık kasa 409. | `C11-REOPEN[parallel]`, `C11-REOPEN[permission-midnight]` |
| [Migration ve arşiv](../../db/migrations/011_cash_reopening.sql) | 010 uygulanmış veritabanı. Yeniden açma için kapalı günün son sayımı ve yetkili yönetici. | Eski kasa kayıtları yerinde kalır. Her yeniden açılış bir önceki sayımı, nakit/POS tutarını, kapanış ve yeniden açma kullanıcılarını ve zamanlarını aynı işlemde saklar. Ayrı şubeler arşivi okuyamaz. Depo hatası API’de 503 döndürür. | `C11-REOPEN[upgrade]`, `C11-REOPEN[parallel]` |
| [Kasa ekranı](../../src/web/app/panel/kasa/cash-register.tsx) · [Web geçidi](<../../src/web/app/api/panel/branches/[branchId]/cash/[[...resource]]/route.ts>) | Bugünün kasa ekranı, kapalı durum ve yetkili oturum. | **Kasayı yeniden aç** işlemi günün kasasını ve satışları açar. **Önceki kapanışlar** tablosu yenilemeden sonra görünür. Eski sayaçla kapanış denemesi reddedilir. | `PANEL-09B-CASH[reopen]`, `PANEL-09B-DAY[*]` |

Üretim veya kalıcı yerel kurulumda [README’deki migration](../../README.md#postgresql-fiyat-akışı) uygulanır ve güncel API ile web süreçleri başlatılır. Sentetik başlatıcı migration’ı kendi geçici veritabanına uygular.

## Test sonuçları

| Kimlik | Durum | Gözlenen | Çıkış | Süre (sn) | Kanıt |
| --- | --- | --- | ---: | ---: | --- |
| `C11-REOPEN[upgrade]` | Geçti | Mevcut 2.500,00 TL kapanış, 300,00 TL POS ve iki hareket aynı kasa gününde korundu. | 0 | 1.310 | [Log](<../../artifacts/cash-reopening/api-attempt-1/logs/C11-REOPEN[upgrade].log>) |
| `C11-REOPEN[parallel]` | Geçti | Paralel istekler 200/409. Geciken kapanış ve yeniden açılış reddedildi. İki sayım arşivlendi. | 0 | 1.327 | [Log](<../../artifacts/cash-reopening/api-attempt-1/logs/C11-REOPEN[parallel].log>) |
| `C11-REOPEN[permission-midnight]` | Geçti | Oturumsuz 401, yetkisiz 403, yabancı şube 404. Gece yarısından sonra önceki gün 409, yeni gün açılışı 201. | 0 | 1.310 | [Log](<../../artifacts/cash-reopening/api-attempt-1/logs/C11-REOPEN[permission-midnight].log>) |
| `PANEL-09B-CASH[reopen]` | Geçti | Önceki sayım 2.000,00 TL ve POS 300,00 TL yenilemeden sonra da görünür. Yeniden açma ve 1.250,00 TL nakit satış sonrası 3.250,00 TL kapanış. | 0 | 3.723 | [Log](<../../artifacts/cash-reopening/browser-attempt-2/logs/PANEL-09B-CASH[reopen].log>) |
| `PANEL-C11-HAZIR[3002,5082]` | Geçti | API 200. Normal Chrome örnek kasanın kapalı durumunu, 2.000,00 TL tutarı ve yeniden açma düğmesini gösterdi. | 0 | 1.101 | [Log](<../../artifacts/cash-reopening/preview-attempt-1/logs/PANEL-C11-HAZIR[3002,5082].log>) |

Kasa ve satış PostgreSQL paketi **29 Geçti**. Diğer dört Chrome koşusu mevcut mağaza günü, kasa, önceki açık gün ve satış davranışını doğruladı. [API koşuları](../../artifacts/cash-reopening/api-attempt-1/index.json) · [Tarayıcı koşuları](../../artifacts/cash-reopening/browser-attempt-1/index.json)

İlk web derlemesi üç boş, yinelenmiş yerel tip dizini nedeniyle durdu. Dizinler kaldırılınca derleme geçti. İlk yeniden açma tarayıcı koşusu kasa hareketi türünü bulamadı. Kasa formunu hedefleyen seçiciyle tekrar geçti. [İlk derleme](../../artifacts/cash-reopening/build-attempt-1/logs/build-web.log) · [Son derleme](../../artifacts/cash-reopening/build-attempt-2/logs/build-web.log) · [İlk tarayıcı denemesi](<../../artifacts/cash-reopening/browser-attempt-1/logs/PANEL-09B-CASH[reopen].log>)
