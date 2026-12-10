# 15 · Pilot ortamı, çoklu terminal ve geri yükleme

**Test ortamında doğrulandı. Gerçek pilot için hazır değil.** Provada ASP.NET Core Release derlemesi, Next.js üretim derlemesi ve izole PostgreSQL 18.6 kullanıldı. Web 3000 ve API 5080’de iki ayrı pencereli Chrome profili aynı sentetik demo şubesine bağlandı. TV ve vitrin üçüncü tarayıcı bağlamında çalıştı. [14 kullanıcı kabulü](panel-14.md#manuel-kabul) · [09B mağaza günü](panel-09b.md) · [10 ödeme](panel-10.md) · [11 fiş ve belge](panel-11.md) · [12 rapor](panel-12.md) · [13 atölye](panel-13.md)

Git tabanı ve yerel `origin/main` kaydı `f061698834116719908fb4b80024789d97ee0c1c`. Migration sırası 001–018, son dosya `018_stock_operations.sql`. 15 bir şema değişikliği getirmedi. [Git ve migration dosya özetleri](../../artifacts/panel-15/rehearsal-attempt-3/source.json)

## Çoklu terminal ve fiyat

| Kontrol | Girdi | Beklenen ve gözlenen | Kanıt |
| --- | --- | --- | --- |
| `P15-TERMINALS[2,TV,VITRIN]` | Sentetik CSV açılışı, iki parçalı vadeli alım, iki bağımsız tarayıcı profili, bir barkod yarışına giren iki farklı satış isteği. | Önizleme sırasında kasa kaydı yok. Açılıştan ve teslimden sonra diğer terminal barkodları okudu. Son parçada HTTP **201/409**, bir satış, bir stok çıkışı ve **1.250,00 TL** tek tahsilat. | [Koşu](<../../artifacts/panel-15/rehearsal-attempt-3/logs/P15-TERMINALS[2,TV,VITRIN].log>) |
| Aynı koşuda tahsilat ve kapanış | İlk vadeli satıştan 500 TL tahsilat, 25 USD × 34 TL alış, 100 TL hurda alış, yarışın kazanan satışına tam iade ve 1.550 TL sayım. | Özet ve kaynak raporlarında alım **1.600,00 TL**, brüt **2.500,00 TL**, iade **1.250,00 TL**, net **1.250,00 TL**. Stok **1**, kapanış **1.550,00 TL**, fark **0,00 TL**, **25,00 USD**, **0,00 EUR**, **1,875000 has g**. Satış raporundan özgün satışa gidildi. | [Özet](../../artifacts/panel-15/rehearsal-attempt-3/pilot/magaza-ozeti.png) · [Rapordan satışa](../../artifacts/panel-15/rehearsal-attempt-3/pilot/rapordan-satisa.png) · [Kaynak referansları](../../artifacts/panel-15/rehearsal-attempt-3/pilot/references.json) |
| Aynı koşuda e-belge | İlk vadeli satış, sentetik taraf bilgileri, test e-Arşiv ve kontrollü sağlayıcı zaman aşımı. | İlk gönderim belirsiz, durum sorgusu aynı UUID ile gönderildi sonucunu döndürdü. Gerçek belge çağrısı yapılmadı. | [Koşu](<../../artifacts/panel-15/rehearsal-attempt-3/logs/P15-TERMINALS[2,TV,VITRIN].log>) |
| Aynı koşuda TV ve vitrin | Sentetik operatör yayını, yeni fiyat, kaynak durması, tekrar yayın. | Her iki ekranda **5.050,00/v1 FRESH → 5.155,00/v2 FRESH → 5.155,00/v2 STALE → 5.255,00/v3 FRESH**. Sağlayıcı taşımasının ayrı yenileme ve hata regresyonları da geçti. | [TV bayat](../../artifacts/panel-15/rehearsal-attempt-3/pilot/tv-bayat.png) · [Vitrin toparlanma](../../artifacts/panel-15/rehearsal-attempt-3/pilot/vitrin-toparlanma.png) · [Sağlayıcı koşuları](../../artifacts/panel-15/rehearsal-attempt-3/index.json) |

[Pencereli Chrome koşucusu](../../tests/pilot/terminals.mjs) tanımlı sentetik girdiyle gerçek giriş ve CSV panel formunu çalıştırır. Alış, satış, tahsilat, belge ve kapanışı aynı iki tarayıcı profilinin kimlik doğrulanmış panel API’lerinden gönderir. Manuel kılavuz bu işlemlerin panel formlarındaki adımlarını verir.

## Yedekleme ve geri yükleme

- **Yedek Geçti.** Satışların kapanışından sonra PostgreSQL anlık görüntüsü dışa aktarıldı ve `pg_dump --format=custom --snapshot=...` ile **325.090 bayt** sentetik arşiv oluşturuldu. Yedeğin veritabanı zamanı **10 Aralık 2026 16:22:55.522596 TSİ**, komut süresi **0,050 sn**. Arşiv SHA-256 ve `pg_restore --list` denetimleri geçti. [Yedek metaverisi](../../artifacts/panel-15/rehearsal-attempt-3/pilot/pilot.json) · [Arşiv denetimi](<../../artifacts/panel-15/rehearsal-attempt-3/logs/P15-BACKUP[custom].log>)
- **Geri yükleme Geçti.** Başlangıçta uygulama tablosu olmayan ayrı kümede `pg_restore --exit-on-error --single-transaction` **0,105 sn** sürdü. Yedeğe bağlı **22** tablonun satırları ve alanları kaynakla eşleşti. İki barkod ve tek satılabilir parça, özgün satış ve iade, TL/döviz/altın bakiyeleri, kapanış ve iki cari ekstre API’den doğrulandı. [Geri yükleme koşusu](<../../artifacts/panel-15/rehearsal-attempt-3/logs/P15-RESTORE[isolated].log>) · [Zaman ölçümü](../../artifacts/panel-15/rehearsal-attempt-3/pilot/restore.json)
- **Rol ve sağlayıcı yalıtımı Geçti.** Tabloların sahibi `bilsoft_migration`. `bilsoft_app` DDL ve RLS atlama yetkisi taşımıyor. Yönetici sadece demo ve demo-a-ek şubelerini gördü, yabancı şube HTTP 404 döndürdü. Geri yüklenen kopyada e-belge yazımı HTTP 409 `provider_disabled`. Kur sağlayıcısı ayarsız açıldı ve üç kayıtlı kur snapshot’ı korundu. [Rol ve yalıtım kayıtları](<../../artifacts/panel-15/rehearsal-attempt-3/logs/P15-RESTORE[isolated].log>)

Bu ölçümler yerel sentetik veri hacmine aittir. **Zamanlı yedek Bloke.** İncelenen dağıtım/yapılandırmada zamanlama ve iş geçmişi bulunmadı. Yetkili staging yedek işi tanımlandığında son başarılı çalışmanın zamanı, çıkış kodu, arşiv SHA-256, saklama süresi ve ayrı hedefe deneme geri yüklemesi birlikte doğrulanmalı. Provadaki elle çalıştırılan yedek, zamanlama kanıtından ayrı kayıtlıdır. [Önkoşul envanteri](../../artifacts/panel-15/final-checks-attempt-1/prerequisites.json)

## Migration ve işletim

**017 → 018 ve geri dönüş Geçti.** Eski sürüm `5de2476` arşivlenmiş kaynak kodundan derlendi. Önce 017 üzerinde kasa ve stok açıldı. 018 sonrası özgün barkod okunabildi ve sayım farkıyla stoktan çıktı. Eski uygulama aynı 018 kaydında parçayı satılabilir gösterdi. Geri dönüş için 017 yedeği ayrı boş veritabanına **0,093 sn** içinde yüklendi ve eski uygulama bu veritabanında hazır oldu. Yedekten sonra oluşan sayım, ayrı 018 karantina yedeğinden **0,105 sn** içinde özgün kimliğiyle geri alındı. [Migration ve geri dönüş koşusu](<../../artifacts/panel-15/final-checks-attempt-1/logs/P15-MIGRATION[017,018,rollback].log>) · [017 yedek anı](../../artifacts/panel-15/final-checks-attempt-1/migration/before-018.json) · [018 karantina doğrulaması](../../artifacts/panel-15/final-checks-attempt-1/migration/quarantine-recovery.json)

Geri dönüş provasında 017 anlık görüntüsü **16:24:04.334570 TSİ**. Kaynakta sayım **16:24:04.901020 TSİ** idi ve 017 geri dönüşünde yoktu. Sonraki yedek **16:24:05.361237 TSİ** anını, yaklaşık **1,027 saniye** sonraki durumu korudu. Olası kayıp aralığı son alınan yedeğin anı ile yazımların durdurulduğu an arasındaki işlemlerdir. İşletim sırası:

1. Yazımları durdurun ve devam eden işlemlerin tamamlanmasını bekleyin. Kesim zamanını ve son satış, kasa, transfer ve belge referanslarını alın.
2. 018 veritabanını değişiklik yapmadan saklayın. Ayrı bir 018 karantina yedeği çıkarın, sağlayıcıları kapalı tutun ve yedeği doğrulayın.
3. 017 yedeğini ayrı hedefe yükleyin, önceki API ve web sürümünü birlikte o hedefe bağlayın. Sağlık, roller, barkodlar ve kasa tutarları kontrol edildikten sonra yönlendirmeyi değiştirin.
4. Aralıkta yazılmış satış/iade, kasa/cari, sayım, transfer ve e-belge kayıtlarını karantina kopyasından kaynak kimliğiyle listeleyip fiziksel stok, kasa ve sağlayıcı durumuyla mutabakat yapın. 018’e dönüldüğünde özgün işlemler bu kopyadan kurtarılabilir. 017’de karşılığı olmayan kayıtlar, iş kurallarına göre onaylı düzeltme veya ileri geçiş gerektirir. Gönderilmiş belge için önce özgün UUID’nin sağlayıcı durumu teyit edilir. Otomatik uygulama birleştirmesi veya WAL/PITR denenmedi.

| Arıza | Beklenen ve gözlenen | Kanıt |
| --- | --- | --- |
| PostgreSQL durdurma | API canlılık **200**, hazırlık, özel rapor ve web fiyatı **503**. PostgreSQL tekrar başlayınca hazırlık ve rapor **200**. Gözlenen kesinti ve toparlanma **0,258 sn**. | [Koşu](<../../artifacts/panel-15/rehearsal-attempt-3/logs/P15-OUTAGE[postgres].log>) · [PostgreSQL logu](../../artifacts/panel-15/rehearsal-attempt-3/outages/outage-pg.log) · [API logu](../../artifacts/panel-15/rehearsal-attempt-3/outages/outage-api.log) |
| Kestrel durdurma | Canlılık bağlantısı kesildi ve Next.js fiyat vekili **503** döndürdü. Aynı adreste yeniden başlayınca iki sağlık ucu ve vekil **200**. Gözlenen kesinti ve toparlanma **0,499 sn**. | [Koşu](<../../artifacts/panel-15/rehearsal-attempt-3/logs/P15-OUTAGE[kestrel].log>) |
| Üretim yapılandırmasında test oturumu | İzole **Production** API test OIDC belirtecini reddetti. Özel özet **401**. | [Chrome koşusu](<../../artifacts/panel-15/rehearsal-attempt-3/logs/PANEL-09B-LOGIN[production].log>) |

Merkezî alarm teslimatı **Bloke**. Testte durum geçişleri ve süreç logları kaydedildi. Kullanılabilir alarm hedefi, alıcı ve teslimat geçmişi bulunmadı. [Önkoşul envanteri](../../artifacts/panel-15/final-checks-attempt-1/prerequisites.json)

## Gerçek pilot önkoşulları

| Kimlik | Durum | Eksik önkoşul ve etkilenen işlem |
| --- | --- | --- |
| `P15-STAGING[HTTPS]` | Bloke | Yetkili staging adresi, geçerli TLS zinciri, erişim ve kurulu servis bilgileri yok. Uzak masaüstleri, HTTPS çerezleri, müşteri panoları, sağlık ve rol ayrımı staging’de teyit edilemedi. |
| `AUTH-LIVE-01` | Bloke | Gerçek HTTPS OIDC issuer, API audience, kayıtlı panel istemcisi, farklı şube ve roller için yetkili test hesapları. Gerçek giriş, yetki, süre dolumu ve iki terminal oturumları etkilenir. [Önceki kanıt](panel-03.md#otomatik-doğrulama) |
| `P15-IZIBIZ[test]` | Bloke | Yetkili İzibiz test hesabı, onaylı kuyumculuk belge örnekleri ve gerçek entegratör adaptörü/UBL-TR gidiş ve dönüş doğrulaması. Gerçek e-Arşiv/e-Fatura, sorgu, iptal ve belge iadesi etkilenir. [11 sağlayıcı kaydı](panel-11.md#entegratör-ve-belge-alanları) |
| `P15-RATES[live]` | Bloke | Güncel, yetkili sağlayıcı turu ve kapsanan alış/satış yönleri için kanıt. 8 Aralık’taki gerçek koşuda dört istekle has gram satış ve USD/EUR yönleri geldi. Has gram alış ve gümüş iki yönü eksikti. Ziynet prim/iskonto onayı da gerekli. Bu provada canlı anahtar kullanılmadı. TV/vitrin, döviz ve kurla has gram kapama etkilenir. [09 gerçek kaynak kanıtı](panel-09.md#gerçek-sağlayıcı-kabulü) |
| `P15-SCANNER[physical]` | Bloke | Hedef masaüstlerinde fiziksel barkod okuyucu ve gerçek etiket/baskı örnekleri. Okuyucunun Enter sonlandırıcısı, yerel klavye düzeni, etiket okunabilirliği, satış ve stok sayımı etkilenir. |
| `P15-DATA[mapping]` | Bloke | Yetkili ve anonimleştirilmiş üretim şeması örneği, alan eşlemesi ve şube bazında açılış mutabakatı. Gerçek ürün/barkod, kasa ve TL/has gram cari açılışları etkilenir. |
| `P15-OPS[alerts,backup]` | Bloke | Pilot ortamına bağlı zamanlı yedek işi, saklama ve geri getirme kanıtı, alarm hedefi/alıcıları ve kabul edilen RPO/RTO. Olay bildirimi ve kesintide veri kurtarma taahhüdü etkilenir. |
| `P15-PRODUCTION` | Atlandı | Üretim yayını, canlı veri aktarımı ve üretim migration’ı ayrı onay kapsamındadır. |

Bu açık maddeler için gerçek ortam koşusu yok. Komut, çıkış kodu ve süre uygulanamaz. [İncelenen yapılandırma ve koşular](../../artifacts/panel-15/kosular.md)

## Manuel kabul

### Başlatıcı ve iki Chrome profili

Standart portlarda temiz pilot hazırsa doğrudan iki Chrome profili açılabilir. Kur kaynağına komut yazmak için başlatıcıyı kendi Terminal pencerenizde açın. Bu komut önceki Bilsoft oturumunun sahipliğini denetleyip yeni temiz sentetik veritabanı açar.

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual --pilot
```

```sh
curl --fail --silent --show-error http://127.0.0.1:5080/health/ready
PILOT_CHROME_A="$(mktemp -d /tmp/bilsoft-pilot-chrome-a.XXXXXX)"
PILOT_CHROME_B="$(mktemp -d /tmp/bilsoft-pilot-chrome-b.XXXXXX)"
open -na "Google Chrome" --args --user-data-dir="$PILOT_CHROME_A" http://127.0.0.1:3000/panel
open -na "Google Chrome" --args --user-data-dir="$PILOT_CHROME_B" http://127.0.0.1:3000/panel
```

Her iki profilde **Giriş yap → İşletme Yöneticisi → demo**. [TV](http://127.0.0.1:3000/tv) ve [Vitrin](http://127.0.0.1:3000/vitrin) ayrı sekme veya ekranda açılır. [Açılış ve Stok İşlemleri](http://127.0.0.1:3000/panel/stok-islemleri) · [Stok](http://127.0.0.1:3000/panel/stok) · [Hızlı Satış](http://127.0.0.1:3000/panel/satis) · [Cari](http://127.0.0.1:3000/panel/cari) · [Döviz ve POS](http://127.0.0.1:3000/panel/odemeler) · [Altın](http://127.0.0.1:3000/panel/altin) · [Belgeler](http://127.0.0.1:3000/panel/belgeler) · [Kasa](http://127.0.0.1:3000/panel/kasa) · [Raporlar](http://127.0.0.1:3000/panel/raporlar)

| Sıra | Uygulama | Beklenen |
| --- | --- | --- |
| 1 · Terminal A | **Stok İşlemleri → Açılış aktarımı**. [Ürün CSV](../../tests/pilot/opening-product.csv), [kasa CSV](../../tests/pilot/opening-cash.csv), [cari CSV](../../tests/pilot/opening-accounts.csv). Tekil stok dosyasını boş bırakın. Önizle ve onayla. | 1 kart, stok **0**, kasa **2.000,00 TL**. Müşteri **500,00 TL / 1,250000 has g**, tedarikçi **800,00 TL / 2,500000 has g**. |
| 2 · Terminal A | **Cari → Alış belgelerini aç → Yeni alış belgesi**. Sentetik Pilot Tedarikçisi. `PILOT-15-01` kartından iki satır. Fiziksel/metal gram sırasıyla **2,500/2,500** ve **3,000/3,000**. Her satır **800,00 TL**, alışta nakit **0,00**. Kaydet, onayla, teslim al. | Alış **1.600,00 TL**, stok **2** ve ilk iki barkod. Tedarikçi toplam **2.400,00 TL**, kasa **2.000,00 TL**. |
| 3 · Terminal B | **Hızlı Satış**. `BK-D000001` okutun, **Sentetik Pilot Müşterisi** ve alınan nakit **0,00** ile satışı onaylayın. | Satış **1.250,00 TL** vadeli. Stok **1**, müşteri **1.750,00 TL**, kasa **2.000,00 TL**. |
| 4 · İki terminal | İkisinde de `BK-D000002` barkodunu sepete alın. **Müşterisiz nakit satış** ile onayları olabildiğince eşzamanlı verin. Kazanan satışı kaydedin. | Bir satış, bir ret. Stok **0**, kasa **3.250,00 TL**, tek **1.250,00 TL** nakit satış hareketi. |
| 5 · Terminal B | Müşteri ekstresinden ilk **1.250 TL vadeli satışa** **500,00 TL** tahsilat kaydedin. | İlk satış kaynağında kalan **750,00 TL**, kart toplam **1.250,00 TL**, kasa **3.750,00 TL**. |
| 6 · Terminal A | **Döviz ve POS → Mağaza müşteriden döviz alır**, **25 USD**, kur **34,00**. **Hurda ve Altın Kasası → Nakit hurda alımı**, aynı müşteri, fiziksel **2,750**, metal **2,500**, milyem **750**, anlaşılan bedel **100,00 TL**. | Döviz alımı sonrası kasa **2.900,00 TL** ve **25,00 USD**. Hurda alımı sonrası kasa **2.800,00 TL** ve altın kasası **1,875000 has g**. |
| 7 · Terminal A | Yarışın kazanan nakit satışında **Tam iadeyi onayla**. | Kasa **1.550,00 TL**, stok **1**, satılabilir barkod `BK-D000002`. İade özgün 1.250 TL satışa bağlı. |
| 8 · Terminal A | Test taraf bilgilerini aşağıdaki değerlerle kaydedin. **İlk vadeli satış → e-Fatura / e-Arşiv → e-Arşiv Fatura → Taslağı oluştur ve önizle → Test belgesini gönder → Durumu sorgula**. | İlk gönderim belirsiz. Sorgu aynı UUID ve bir test belge numarası ile gönderildi gösterir. |
| 9 · Terminal A/B | **Kasa → Sayılan nakit 1550,00 → Günü kapat**. Diğer terminalde Mağaza Özeti’ni yenileyip beş raporu açın. | Brüt **2.500,00 TL**, iade ve net **1.250,00 TL**, alım **1.600,00 TL**, stok **1**, kapanış **1.550,00 TL**, fark **0,00 TL**. Döviz **25 USD**, altın **1,875000 has g**. Cari müşteri **1.250 TL / 1,250000 has g**, tedarikçi **2.400 TL / 2,500000 has g**. Rapor satırları özgün satış, iade, alış, kasa ve ekstreyi açar. |
| 10 · TV/vitrin | Başlatıcının terminalinde `guncelle` yazın. Yeni yayını gördükten sonra `duraklat` yazın. Son kaynak zamanından itibaren 90 saniye geçince iki ekranı kontrol edin. `baslat` yazın. | **5.050,00 → 5.155,00 TL**, kaynak kesilince son sürüm **STALE**, tekrar yayınla yeni sürüm **FRESH**. |

Test tarafları: **Belge Ayarları** ekranında mağaza **Sentetik Pilot**, düzenleyen tür **Kurumsal**, unvan **Sentetik Kuyumcu**, VKN **0000000000**, vergi dairesi **Test**, adres **Örnek Sokak 1**, ilçe **Merkez**, il **İstanbul**, ülke **TR**. **Cari → Sentetik Pilot Müşterisi → Müşteri belge bilgileri** ekranında bireysel ad **Sentetik**, soyad **Müşteri**, TCKN **00000000000**, adres **Örnek Sokak 2**, diğer adres alanları aynı. Bu değerler sentetik e-Arşiv içindir.

### Otomatik provayı yeniden çalıştırma

Release API/test projesi ve üretim web derlemesini README’nin mevcut komutlarıyla hazırlayın. Kabul oturumundan bağımsız otomatik prova varsayılan olarak geçici port kullanır. Her tekrar için yeni çıktı dizini seçin.

```sh
env PLAYWRIGHT_CHANNEL=chrome PLAYWRIGHT_HEADED=1 \
  python3 -B tests/pilot/rehearse.py --output artifacts/panel-15/manual-replay-attempt-1
```

**`M15-KABUL[kullanıcı]` · Çalıştırılmadı.** Manuel kabul kullanıcıya ait. Komut, çıkış kodu ve süre uygulanamaz.
