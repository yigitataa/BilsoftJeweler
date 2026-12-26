# Kod atlası · Doğrulama ve bakım

[Çevrimdışı atlas](../../kod-atlasi/index.html) · [Özellik metinleri](../../kod-atlasi/ozellikler.md) · [Kök dizin](../../../README.md)

## Sonuçlar

Her satırdaki kanıt bağlantısı tam komutu, gözlemi, çıkış kodunu, süreyi, ortamı, kaynak commit'ini ve üretim dosyalarının içerik özetini içerir. Aynı kimlikte en büyük deneme numarası son durumdur. Bunlar dokümantasyon testleridir. Dizine alınan ürün testleri çalıştırılmadı. İlgili ürün koşusu için çıkış kodu ve süre uygulanamaz.

| Kimlik | Deneme | Durum | Beklenen | Gözlenen | Çıkış | Süre | Kayıt |
| --- | ---: | --- | --- | --- | ---: | ---: | --- |
| `KOD-01` | 1 | Geçti | 265 kaynak dosyasından çevrimdışı HTML oluşturulur. | 265 dosya, 34894 satır, 92 HTTP eşlemesi | 0 | 0.479 s | [Kanıt](KOD-01-deneme-1.log) |
| `KOD-01` | 2 | Geçti | 265 kaynak dosyasından çevrimdışı HTML oluşturulur. | 265 dosya, 34894 satır, 92 HTTP eşlemesi | 0 | 0.515 s | [Kanıt](KOD-01-deneme-2.log) |
| `KOD-02` | 1 | Geçti | Tüm dosyalar, maskelenmiş örnek, satırlar, notlar, bildirimler ve HTTP bağlantıları uyumlu olmalı. | 265 dosya, 34894 satır ve not, 1968 bildirim, 92 HTTP eşlemesi, 18 bölüm. Kaynak ve bağlantı kontrolleri tamamlandı. | 0 | 0.118 s | [Kanıt](KOD-02-deneme-1.log) |
| `KOD-02` | 2 | Geçti | Tüm dosyalar, maskelenmiş örnek, satırlar, notlar, bildirimler ve HTTP bağlantıları uyumlu olmalı. | 214 bağlı test senaryosu. 34.894 satır, 1.968 bildirim ve 92 HTTP eşlemesi doğrulandı. | 0 | 0.122 s | [Kanıt](KOD-02-deneme-2.log) |
| `KOD-03[1366x900]` | 1 | Bloke | Çevrimdışı arama, bölüm, dosya, bildirim, satır ve HTTP geçişleri çalışmalı, yatay taşma olmamalı. | Kısıtlı çalışma ortamında Chromium başlatılamadı. | 1 | 0.645 s | [Kanıt](KOD-03%5B1366x900%5D-deneme-1.log) |
| `KOD-03[1366x900]` | 2 | Kaldı | Çevrimdışı arama, bölüm, dosya, bildirim, satır ve HTTP geçişleri çalışmalı, yatay taşma olmamalı. | Test, dosya adını ararken boş olan satır listesi için görünürlük bekledi. | 1 | 5.779 s | [Kanıt](KOD-03%5B1366x900%5D-deneme-2.log) |
| `KOD-03[1366x900]` | 3 | Geçti | Çevrimdışı arama, bölüm, dosya, bildirim, satır ve HTTP geçişleri çalışmalı, yatay taşma olmamalı. | Chromium 159.0.8154.6 · 1366×900 · 18 bölüm, SignalR, kod, bildirim, arama, satır 27, dizin, 92 uç, ödeme bağlantısı ve yatay taşma kontrolleri tamamlandı. | 0 | 0.813 s | [Kanıt](KOD-03%5B1366x900%5D-deneme-3.log) |
| `KOD-03[1366x900]` | 4 | Geçti | Çevrimdışı arama, bölüm, dosya, bildirim, satır ve HTTP geçişleri çalışmalı, yatay taşma olmamalı. | Chromium 159.0.8154.6 · 1366×900 · 18 bölüm, SignalR, kod, bildirim, arama, satır 27, dizin, U-05[90s], 92 uç, ödeme bağlantısı ve yatay taşma kontrolleri tamamlandı. | 0 | 0.815 s | [Kanıt](KOD-03%5B1366x900%5D-deneme-4.log) |
| `KOD-03[390x900]` | 1 | Kaldı | Çevrimdışı arama, bölüm, dosya, bildirim, satır ve HTTP geçişleri çalışmalı, yatay taşma olmamalı. | Test, dosya adını ararken boş olan satır listesi için görünürlük bekledi. | 1 | 5.546 s | [Kanıt](KOD-03%5B390x900%5D-deneme-1.log) |
| `KOD-03[390x900]` | 2 | Geçti | Çevrimdışı arama, bölüm, dosya, bildirim, satır ve HTTP geçişleri çalışmalı, yatay taşma olmamalı. | Chromium 159.0.8154.6 · 390×900 · 18 bölüm, SignalR, kod, bildirim, arama, satır 27, dizin, 92 uç, ödeme bağlantısı ve yatay taşma kontrolleri tamamlandı. | 0 | 0.753 s | [Kanıt](KOD-03%5B390x900%5D-deneme-2.log) |
| `KOD-03[390x900]` | 3 | Geçti | Çevrimdışı arama, bölüm, dosya, bildirim, satır ve HTTP geçişleri çalışmalı, yatay taşma olmamalı. | Chromium 159.0.8154.6 · 390×900 · 18 bölüm, SignalR, kod, bildirim, arama, satır 27, dizin, U-05[90s], 92 uç, ödeme bağlantısı ve yatay taşma kontrolleri tamamlandı. | 0 | 0.787 s | [Kanıt](KOD-03%5B390x900%5D-deneme-3.log) |
| `KOD-04` | 1 | Geçti | README değişikliğinde boşluk hatası bulunmamalı. | Komut tanı üretmedi. | 0 | 0.009 s | [Kanıt](KOD-04-deneme-1.log) |
| `KOD-04` | 2 | Geçti | README değişikliğinde boşluk hatası bulunmamalı. | Komut tanı üretmedi. | 0 | 0.009 s | [Kanıt](KOD-04-deneme-2.log) |

İlk kaynak incelemesinde kuralların içe aktarımı eksikti. Bu geliştirme hatası resmî koşulardan önce düzeltildi. Chromium için ilk ortam engelinden sonra izinli yerel tarayıcıda devam edildi. Dosya eşleşmesi ile kod satırı eşleşmesi iki ayrı bekleme koşuluyla sınandı. Uygulamanın sunucu süreçleri başlatılmadı.

## İşlevler ve bakım

| Girdi ve uygulama | Çıktı | Hata davranışı ve sınama |
| --- | --- | --- |
| [Üretici](../../kod-atlasi/uret.py) Git dosya listesini, [dosya açıklamalarını](../../kod-atlasi/dosyalar.txt), özellik metinlerini ve şablonu alır. | index.html içine kaynak, not, tanım, senaryo ve HTTP dizinini gömer. Ortam örneğinin değerlerini değiştirir. | Tanımsız bir kaynak türünde veya okunamayan girdide üretim hata verir. KOD-01 ve KOD-02 |
| [Not üretimi](../../kod-atlasi/satirlar.py) dosya yolunu ve satırlarını [dil kuralları](../../kod-atlasi/kurallar.py) ve [iş kuralları](../../kod-atlasi/notlar.txt) ile eşler. | Her fiziksel satır için Türkçe not, tanınan bildirimler için satır numarası verir. | Özel eşleşme yoksa daha genel bir sözdizimi notu kullanır. KOD-02 sayıları ve seçili iki iş kuralını denetler. Bütün yorumların anlam doğruluğunu ölçmez. |
| [Gezinme ve arama](../../kod-atlasi/sayfa.html.in) sorgu, dosya kimliği, bölüm, bildirim veya satır numarası alır. | İlgili sayfayı gösterir ve hedef satırı vurgular. Tekil ad eşleşmeleri sözcük temellidir. | Eşleşmeyen arama sıfır sonuç, geçersiz sayfa ana ekran verir. Satır kutusu dosya sınırını denetler. KOD-03 her iki görünümde çalışır. |
| [Kapsam kontrolü](../../kod-atlasi/dogrula.py) indeks ile çalışma ağacını karşılaştırır. [Tarayıcı testi](../../kod-atlasi/tarayici.mjs) genişlik ve isteğe bağlı görüntü yolu alır. | Sonuç özetini ve istenirse ekran görüntüsünü üretir. | Eksik içerik, kopuk kaynak eşleşmesi, bekleme hatası veya taşma koşuyu başarısız yapar. KOD-02 ve KOD-03 |
| [README](../../../README.md) başlangıç bağlantılarını sunar. | Yerel HTML, Markdown ve tarihsel rehbere yönlendirir. | KOD-04 izlenen README değişikliğinde boşluk sorunlarını bildirir. |

## Yeniden üretim

Depo kökünden çalıştır. İlk iki komut için Python 3.9 veya üzeri ve Git gerekir. Tarayıcı testleri projede kurulu Playwright ile Chromium'u kullanır.

```sh
python3 -B docs/kod-atlasi/uret.py
python3 -B docs/kod-atlasi/dogrula.py
node docs/kod-atlasi/tarayici.mjs 1366
node docs/kod-atlasi/tarayici.mjs 390
git diff --check -- README.md
```

Yeni bir özellik eklendiğinde açıklamasını ve dosya eşlemesini güncelle. Kaynak metni değişirse özel notların tetikleyicilerini de gözden geçir. Üretici izlenen dosyaların çalışma ağacındaki güncel içeriğini alır. HTML, kaynak kodun bir kopyasını taşıdığı için proje ile aynı paylaşım sınırında tutulmalı.
