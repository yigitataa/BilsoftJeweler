# Kod rehberi doğrulaması · 3 Aralık 2026

Kaynak dosyaları yorum öncesi çalışma ağacıyla karşılaştırıldı. Başlangıçta mevcut yerel değişiklikler bu tabana dahildir. Yeni bir çalışma zamanı işlevi eklenmedi.

Git tabanı `a2a93f8eef14d87e20b54ee3485732e63a4e6c81`. Normal ve kontrollü koşuların değişiklik kümesi SHA-256 değeri `ccc8430f6dc4dd5d27c7084ae2b2b4d8b602808e8014ac96e951ef4fc44d3a02`. Ortam macOS-15.8.3-arm64-arm-64bit, 10.0.404, v22.23.2, 10.9.8, psql (PostgreSQL) 18.6 (Homebrew). Ekran koşularında Playwright 1.65.1 ve kurulu Chrome 158.0.8127.91 kullanıldı. Yerel geçici PostgreSQL kümeleri, test kimlikleri ve fiyatlar sentetikti.

Ham kayıtlar aşağıdaki bağlantılarda ve bu çalışma kopyasındaki `artifacts/kod-rehberi/` dizinindedir. Her adımın logu tam komutu, süreç çıkışını, süreyi, ortamı ve değişiklik kümesini içerir.

## Koşu komutları

- **Normal koşu, ilk deneme.** Çıkış 1, süre 6.746 sn. Ortam izinleri .NET hazırlığını ve PostgreSQL kümesini engelledi. [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-1.log>)
  `env PLAYWRIGHT_CHANNEL=chrome NUGET_PACKAGES=/tmp/bilsoft-web-packages NuGetAudit=false npm_config_cache=/tmp/bilsoft-dec01-npm npm_config_offline=true npm_config_audit=false python3 -B tests/verify.py --output artifacts/kod-rehberi/normal-attempt-1`
- **Normal koşu, ikinci deneme.** Çıkış 0, süre 107.729 sn. Yerel süreç izinleri ve yazılabilir .NET CLI çalışma alanıyla tüm adımlar geçti. [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2.log>)
  `env PLAYWRIGHT_CHANNEL=chrome DOTNET_CLI_HOME=/tmp/bilsoft-comments.JfFeYJ NUGET_PACKAGES=/tmp/bilsoft-web-packages NuGetAudit=false npm_config_cache=/tmp/bilsoft-dec01-npm npm_config_offline=true npm_config_audit=false python3 -B tests/verify.py --output artifacts/kod-rehberi/normal-attempt-2`
- **Kontrollü hata denemesi.** Çıkış 1, süre 2.669 sn. İki assertion beklenen biçimde başarısız oldu ve gerekli raporlar çıktı. [Kayıt](<../../artifacts/kod-rehberi/failure-probe-attempt-1.log>)
  `env PLAYWRIGHT_CHANNEL=chrome DOTNET_CLI_HOME=/tmp/bilsoft-comments.JfFeYJ NUGET_PACKAGES=/tmp/bilsoft-web-packages python3 -B tests/verify.py --output artifacts/kod-rehberi/failure-probe-attempt-1 --failure-probe`
- **Kaynak ve rehber denetimi.** Çıkış 0, süre 0.152 sn. Eklenen yorumlar, Git farkı ve rehber bağlantıları doğrulandı. [Kayıt](<../../artifacts/kod-rehberi/static-attempt-1.log>)
  `python3 -B /tmp/bilsoft-comments.JfFeYJ/check.py`

## Kaynak ve rehber

| Kimlik | Durum | Beklenen | Gözlenen | Kanıt |
| --- | --- | --- | --- | --- |
| `KR-01` | Geçti | Yorumlar çıkarılınca çalıştırılan kaynak ve yapılandırma başlangıçla eşleşir. | 40 dosyada 285 yorum satırı çıkarıldığında önceki baytlar birebir eşleşti. Belge üzerinden açıklanan 7 dosya da eşleşti. | [Kayıt](<../../artifacts/kod-rehberi/static-attempt-1.log>) · [Dosya SHA-256 özetleri](<../../artifacts/kod-rehberi/source-check.tsv>) |
| `KR-02` | Geçti | Rehber tüm kapsamı ve geçerli yerel bağlantıları içerir. Git farkında boşluk hatası bulunmaz. | 47 dosya kapsandı, 94 bağlantı ve README giriş bağlantısı doğrulandı. Git boşluk uyarısı vermedi. | [Kayıt](<../../artifacts/kod-rehberi/static-attempt-1.log>) |

## Önceki deneme

İlk koşunun adımları aşağıda. İki .NET geri yüklemesi, koşucu tarafından `Kaldı` kaydedildi. Loglarda neden kullanıcı dizinine yazma izninin eksikliği olarak görünüyor. Bağlı derleme ve testler `Çalıştırılmadı` durumunda kaldı. Adım başına çıkış ve süre bu örneklerde uygulanamaz. [İlk deneme dizini](<../../artifacts/kod-rehberi/normal-attempt-1/index.json>)

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre | Kanıt |
| --- | --- | --- | --- | --- | --- | --- |
| `restore-api` | Kaldı | API paketleri kilitli yüklenir. | CLI kullanıcı dizinine yazamadı. | 1 | 0.067 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-1/logs/restore-api.log>) |
| `restore-tests` | Kaldı | Test paketleri kilitli yüklenir. | CLI kullanıcı dizinine yazamadı. | 1 | 0.061 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-1/logs/restore-tests.log>) |
| `install-web` | Geçti | npm ci başarıyla tamamlanır. | Kilitli web paketleri kuruldu. | 0 | 2.909 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-1/logs/install-web.log>) |
| `migration` | Bloke | Geçici küme şema ve fixture yükler. | initdb paylaşımlı bellek oluşturamadı. | 77 | 0.797 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-1/logs/migration.log>) |
| `build-web` | Geçti | Üretim web derlemesi çıkar. | Next.js üretim derlemesi tamamlandı. | 0 | 2.539 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-1/logs/build-web.log>) |

## Son normal koşu

İkinci koşu çıkış 0 ile tamamlandı. Ortak adımların tam komutları, ortam bilgileri ve kanıt yolları dizinde yer alır. [Son normal koşu dizini](<../../artifacts/kod-rehberi/normal-attempt-2/index.json>) · [Kaynak manifestosu](<../../artifacts/kod-rehberi/normal-attempt-2/inputs.sha256>)

### Hazırlık ve duman testleri

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre | Kanıt |
| --- | --- | --- | --- | --- | --- | --- |
| `restore-api` | Geçti | API NuGet paketleri kilitli yüklenir. | API geri yüklemesi tamamlandı. | 0 | 0.649 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/restore-api.log>) |
| `restore-tests` | Geçti | Test NuGet paketleri kilitli yüklenir. | Test geri yüklemesi tamamlandı. | 0 | 0.456 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/restore-tests.log>) |
| `install-web` | Geçti | npm ci başarıyla tamamlanır. | Kilitli npm kurulumu tamamlandı. | 0 | 3.001 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/install-web.log>) |
| `migration` | Geçti | Boş DB şeması, roller ve iki örnek şube yüklenir. | Altı tablo ve iki şube oluştu. RLS ve rol izinleri doğrulandı. | 0 | 0.974 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/migration.log>) |
| `build-api` | Geçti | Release API derlenir. | API derlendi. | 0 | 1.523 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/build-api.log>) |
| `build-tests` | Geçti | Release test konsolu derlenir. | .NET test konsolu derlendi. | 0 | 0.639 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/build-tests.log>) |
| `build-web` | Geçti | Next.js üretim derlemesi çıkar. | Statik ve dinamik web yolları üretildi. | 0 | 2.484 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/build-web.log>) |
| `S-01` | Geçti | Beş HTTP duman örneği geçer. | API ve web üzerinden beş TAP testi geçti. | 0 | 0.818 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/S-01.log>) |

Duman örnekleri ortak S-01 süreci içinde çalıştı. Her birinin TAP süresi ve gözlemi aynı kayıtta. [TAP](<../../artifacts/kod-rehberi/normal-attempt-2/logs/S-01.log>)

| Kimlik | Durum | Beklenen | Gözlenen |
| --- | --- | --- | --- |
| `S-01[api-live]` | Geçti | Canlılık GET isteği 200 ve status ok. | 200 ve `{"status":"ok"}`. |
| `S-01[api-method]` | Geçti | Canlılık POST isteği 405. | 405. |
| `S-01[api-missing]` | Geçti | Bilinmeyen API yolu 404. | 404. |
| `S-01[web-home]` | Geçti | Kök yol 200, Türkçe HTML, proje başlığı. | 200, `lang="tr"` ve iki başlıkta Bilsoft Kuyumculuk. |
| `S-01[web-missing]` | Geçti | Bilinmeyen web yolu 404. | 404. |

### Birim ve demo API testleri

**unit.** Ortak süreç çıkışı 0, süre 0.528 sn. [Komut ve gözlemler](<../../artifacts/kod-rehberi/normal-attempt-2/logs/unit.log>) · [TRX](<../../artifacts/kod-rehberi/normal-attempt-2/dotnet/unit.trx>)

| Kimlik | Durum | Beklenen | Gözlenen | Örnek süresi |
| --- | --- | --- | --- | --- |
| `U-01` | Geçti | 5000 × 1,01 = 5050, birim ve yön korunur | 5050.00, TRY_PER_FINE_GRAM ve SELL. | 16,41 ms |
| `U-02` | Geçti | Aynı 5000 kurunda makas %1 → %2, fiyat 5050.00 → 5100.00 ve sürüm 1 → 2 | 5050.00/v1 → 5100.00/v2, kaynak zamanları korundu. | 11,03 ms |
| `U-03[5001]` | Geçti | Makas sonrası 5051,01 → 5055 | 5055.00. | 1,18 ms |
| `U-03[5000]` | Geçti | Makas sonrası 5050 tam kat olarak korunur | 5050.00. | 0,03 ms |
| `U-03[5048]` | Geçti | 5048 → 5050 | 5050. | 0,03 ms |
| `U-03[5050]` | Geçti | 5050 → 5050 | 5050. | 0,03 ms |
| `U-03[5050.01]` | Geçti | 5050,01 → 5055 | 5055.00. | 0,02 ms |
| `U-04[0]` | Geçti | Sıfır ham kur reddedilir | Hesap null, teslim false, v1 korundu. | 0,14 ms |
| `U-04[-1]` | Geçti | Negatif ham kur reddedilir | Hesap null, teslim false, v1 korundu. | 0,03 ms |
| `U-04[TRY_PER_OUNCE]` | Geçti | Uyumsuz birim reddedilir | Hesap null, teslim false, v1 korundu. | 0,03 ms |
| `U-04[decimal.MaxValue]` | Geçti | Taşan hesap reddedilir | Hesap null, teslim false, v1 korundu. | 0,07 ms |
| `U-05[89s]` | Geçti | 89 saniye FRESH | FRESH, 5050.00/v1. | 0,45 ms |
| `U-05[90s]` | Geçti | 90 saniye STALE | STALE, 5050.00/v1. | 0,04 ms |
| `U-05[91s]` | Geçti | 91 saniye STALE | STALE, 5050.00/v1. | 0,02 ms |
| `U-06` | Geçti | 100 saniye önce gözlenen kur yeni teslim edilse de STALE | STALE, UTC kaynak zamanı korundu. | 1,09 ms |
| `U-07` | Geçti | Geçerli kaynak oluşmadan fiyat ve sürüm boş, durum UNAVAILABLE | UNAVAILABLE, beş yayın alanı null. | 0,10 ms |
| `U-08[older]` | Geçti | Geç gelen eski kur güncel yayını korur | Teslim false, 5155.00/v2 korundu. | 0,14 ms |
| `U-08[duplicate]` | Geçti | Aynı gözlem zamanının tekrarı güncel yayını korur | Teslim false, 5155.00/v2 korundu. | 0,02 ms |
| `U-08[future]` | Geçti | Teslimden ilerideki gözlem güncel yayını korur | Teslim false, 5155.00/v2 korundu. | 0,02 ms |

**api-demo.** Ortak süreç çıkışı 0, süre 0.800 sn. [Komut ve gözlemler](<../../artifacts/kod-rehberi/normal-attempt-2/logs/api-demo.log>) · [TRX](<../../artifacts/kod-rehberi/normal-attempt-2/dotnet/api-demo.trx>)

| Kimlik | Durum | Beklenen | Gözlenen | Örnek süresi |
| --- | --- | --- | --- | --- |
| `API-01[demo]` | Geçti | HTTP 200, sözleşme alanları, 5050.00 → 5100.00 ve sürüm 1 → 2 | 200, alanlar eşleşti, 5050.00/v1 → 5100.00/v2. | 196,06 ms |
| `API-01[unknown]` | Geçti | Bilinmeyen şube HTTP 404 | 404. | 62,57 ms |
| `API-02[89s]` | Geçti | HTTP 200 ve FRESH | 200 ve FRESH. | 56,09 ms |
| `API-02[90s]` | Geçti | HTTP 200 ve STALE | 200 ve STALE. | 59,25 ms |
| `API-02[91s]` | Geçti | HTTP 200 ve STALE | 200 ve STALE. | 55,29 ms |
| `API-02[no-source]` | Geçti | HTTP 200, UNAVAILABLE ve JSON null alanlar | 200, UNAVAILABLE ve beş yayın alanı null. | 57,27 ms |

### PostgreSQL ve yönetim API’si

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre | Kanıt |
| --- | --- | --- | --- | --- | --- | --- |
| `AUTH-01` | Geçti | Oturumsuz GET ve PUT 401; üretim hostunda test kimliği geçersiz; satırlar aynı | Dört yönetim isteği 401 döndü ve satırlar korundu. | 0 | 1.426 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/AUTH-01.log>) |
| `AUTH-02` | Geçti | A, B'nin özel kuralını okuyamaz veya değiştiremez; salt okuma üyesi yazamaz | Şubeler arası GET/PUT ve salt okuma üyesinin PUT isteği 404 döndü. Yetkili GET 200. | 0 | 1.509 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/AUTH-02.log>) |
| `AUTH-03` | Geçti | Gerçek uygulama rolünde RLS ve tekrar kullanılan fiziksel bağlantının bağlam temizliği | Commit ve rollback sonrası bağlantı kimliği korundu, kapsam temizlendi, kapsam dışı erişim 42501 aldı. | 0 | 1.363 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/AUTH-03.log>) |
| `AUTH-04` | Geçti | İki şubenin kamu fiyat JSON'u sözleşmedeki alanlarla sınırlıdır | İki şubede 5050.00 ve 6120.00. Kamu alanları ve 90 saniye doğrulandı. | 0 | 1.472 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/AUTH-04.log>) |
| `API-02[postgres]` | Geçti | Bilinmeyen şube 404; snapshot olmayan bilinen şube 200/UNAVAILABLE | Bilinmeyen 404, demo-b 200/UNAVAILABLE ve beş null alan. | 0 | 1.250 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/API-02[postgres].log>) |
| `API-03` | Geçti | Yetkili PUT kuralı ve yayını sürümler, bir denetim kaydı yazar | 200, 5100.00/v2, aynı kur zamanları ve tek denetim satırı. | 0 | 1.481 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/API-03.log>) |
| `API-03[no-fresh-rate]` | Geçti | Taze kur yokken PUT 422 ve kalıcı satırlar aynı | 422 no_fresh_rate, satırlar korundu. | 0 | 1.084 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/API-03[no-fresh-rate].log>) |
| `API-03[missing-spread]` | Geçti | Makas eksikse PUT 400 ve kalıcı satırlar aynı | 400 invalid_request, satırlar korundu. | 0 | 1.165 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/API-03[missing-spread].log>) |
| `API-04` | Geçti | Yetkili yazımda eski expectedVersion 409 ve kalıcı satırlar aynı | 409 conflict, sürüm 2 ve 5100.00 korundu. | 0 | 1.240 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/API-04.log>) |
| `API-04[concurrent]` | Geçti | İki eşzamanlı yetkili PUT 200/409; tek kalıcı değişiklik | 200 ve 409. 0.03 makas tek kazanan oldu, yayın 5150.00/v2. | 0 | 1.510 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/API-04[concurrent].log>) |
| `DB-01` | Geçti | Boş DB migration, iki yapay şube ve rol/RLS ayrımı | Migration ve rol denetimi tamamlandı. Hazırlık 200. | 0 | 1.125 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/DB-01.log>) |
| `DB-02` | Geçti | PostgreSQL ve API yeniden başlayınca yayın ve tüm kalıcı satırlar korunur | Yeniden başlatma sonrasında beş tablonun satırları ve iki yayın korundu. | 0 | 2.335 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/DB-02.log>) |
| `DB-03` | Geçti | Kural, yayın ve denetim birlikte kaydedilir, geçersiz değişiklikler yazılmaz | Kural, yayın ve denetim birlikte yazıldı. Reddedilen işlemler satırları korudu. | 0 | 3.788 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/DB-03.log>) |
| `DB-04` | Geçti | Aynı beklenen sürümle iki eşzamanlı yazımdan biri kazanır | Operatör çıkışları 0 ve 3. 0.03 makasla 5150/v2 kaldı. | 0 | 1.317 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/DB-04.log>) |
| `DB-05` | Geçti | Denetim öncesi hata kural ve yayını geri alır, denetim adedi korunur | 23514 sonrasında satırlar ve 5100.00/v2 korundu. Hata kaldırılınca aynı sürümle deneme başarılı. | 0 | 1.953 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/DB-05.log>) |
| `DB-05[constraints]` | Geçti | Geçersiz şube/FK ve yinelenen gözlem kalıcı yayını değiştirmez | İşletme eşleşmesi ve tekrar reddedildi, yabancı anahtar 23503 döndü. | 0 | 1.593 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/DB-05[constraints].log>) |
| `S-02` | Geçti | Migration, yetki ve DB kesintisi hazırlığı etkiler, canlılığı etkilemez | Canlılık 200 kaldı. Hazırlık DB veya izin yokken 503, döndüklerinde 200. | 0 | 1.429 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/S-02.log>) |

### TV ve vitrin

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre | Kanıt |
| --- | --- | --- | --- | --- | --- | --- |
| `WEB-01` | Geçti | TV ve vitrin aynı 5050.00 / v1 yayınını okur; REST aralığı yaklaşık 5 sn | İki ekran 5050.00/v1 gördü. Sorgu aralığı TV 5003,2 ms ve vitrin 5003,4 ms. | 0 | 10.408 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/WEB-01.log>) |
| `WEB-02` | Geçti | Aynı snapshot, 5100.00 / v2; her ekran en geç 10 sn | 5100.00/v2 TV’de 4959,6 ms, vitrinde 4971,0 ms. Tek snapshot korundu. | 0 | 7.514 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/WEB-02.log>) |
| `WEB-03` | Geçti | Ağ kesikken 90 sn eşiğinde son veriyle STALE | İki ekran da kur sınırında çevrimdışı STALE oldu ve v1’i korudu. | 0 | 13.380 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/WEB-03.log>) |
| `WEB-04[older-http]` | Geçti | Gecikmiş v1, v2 görünümünü geri almaz | Geciken gerçek v1 ile iki ekranda 5100.00/v2 korundu. | 0 | 17.199 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/WEB-04[older-http].log>) |
| `WEB-04[reconnect]` | Geçti | Ağ kesilince son veri korunur, dönüşte yeni yayın okunur | Çevrimdışı STALE. Ağ dönünce 6060.00/v2 her iki ekranda 13,6 ms içinde göründü. | 0 | 13.491 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/WEB-04[reconnect].log>) |
| `WEB-05` | Geçti | Snapshot yokken iki ekran 200 / UNAVAILABLE ve boş alanlar | İki ekranda HTTP 200, UNAVAILABLE ve boş fiyat alanları. | 0 | 2.025 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/WEB-05.log>) |
| `WEB-05[16x9]` | Geçti | 1920×1080 TV ekranında tutar/durum görünür, ekran görüntüsü alınır | 1920×1080 görünümde dört alan sığdı, PNG kaydedildi. | 0 | 2.148 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/WEB-05[16x9].log>) |
| `WEB-05[9x16]` | Geçti | 900×1600 vitrin ekranında tutar/durum görünür, ekran görüntüsü alınır | 900×1600 görünümde dört alan sığdı, PNG kaydedildi. | 0 | 2.110 sn | [Kayıt](<../../artifacts/kod-rehberi/normal-attempt-2/logs/WEB-05[9x16].log>) |

Ekran kanıtları [Yatay TV](<../../artifacts/kod-rehberi/normal-attempt-2/browser/WEB-05[16x9]/WEB-05-16x9.png>) · [Dikey vitrin](<../../artifacts/kod-rehberi/normal-attempt-2/browser/WEB-05[9x16]/WEB-05-9x16.png>).

## Kontrollü hata ve kapsam

Yerel S-03 kontrolü `Geçti`. Beklenen çıkış 1 ve iki hata raporuydu. Gözlenen çıkış 1, süre 2,669 sn. İç senaryolar assertion nedeniyle `Kaldı` kaydedildi. [Toplam koşu](<../../artifacts/kod-rehberi/failure-probe-attempt-1.log>) · [Adım dizini](<../../artifacts/kod-rehberi/failure-probe-attempt-1/index.json>)

| Kimlik | Durum | Beklenen | Gözlenen | Çıkış | Süre | Kanıt |
| --- | --- | --- | --- | --- | --- | --- |
| `S-03[dotnet-failure]` | Kaldı | Kontrollü .NET assertion hatası raporlanır. | Assertion hatası ve Failed TRX oluştu. | 1 | 0.341 sn | [Kayıt](<../../artifacts/kod-rehberi/failure-probe-attempt-1/logs/S-03[dotnet-failure].log>) |
| `S-03[playwright-failure]` | Kaldı | Kontrollü Playwright assertion hatası ve tarayıcı izi raporlanır. | Kaldı JSON ve trace ZIP oluştu. | 1 | 2.039 sn | [Kayıt](<../../artifacts/kod-rehberi/failure-probe-attempt-1/logs/S-03[playwright-failure].log>) |

Kontrollü hata dosyaları [TRX](<../../artifacts/kod-rehberi/failure-probe-attempt-1/dotnet/S-03[dotnet-failure].trx>) · [JSON](<../../artifacts/kod-rehberi/failure-probe-attempt-1/playwright/S-03[playwright-failure].json>) · [Tarayıcı izi](<../../artifacts/kod-rehberi/failure-probe-attempt-1/browser/S-03[playwright-failure]/trace-16x9.zip>).

Uzak GitHub Actions job ve artefakt yükleme kontrolü, ikinci temiz kopya S-04, gerçek JWT sağlayıcısı ve fiziksel TV kabulü yerel yorum ve rehber değişikliğinin kapsamı dışında `Atlandı`. Bu kontroller için süreç çıkışı ve süre uygulanamaz.
