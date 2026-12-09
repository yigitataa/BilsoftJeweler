# 11 · E-Fatura, e-Arşiv ve yazdırılabilir fişler

07 cari kayıtları, 09C çok parçalı alış ve satış, 10 karma ödeme ve tam iade sözleşmeleri kullanıldı. [07](panel-07.md) · [09C](panel-09c.md) · [10](panel-10.md)

## İşlevler

| İşlev | Girdi | Çıktı ve hata davranışı | Test |
| --- | --- | --- | --- |
| [Müşteri belge kartı](../../src/api/Documents/DocumentStore.cs) ve [panel](../../src/web/app/panel/belgeler/document-settings.tsx) | Mevcut şube müşterisi, bireysel veya kurumsal tür, türüne göre ad ve soyad ya da unvan, TCKN/VKN, adres, gerektiğinde vergi dairesi ve e-Fatura etiketi. | Eski kartlar kendi ad ve kimlikleriyle açılır. Belge profili oluşturulana kadar varsayılan tür bireyseldir. Hatalı profil 400, yetkisiz yazım 403, başka şube veya tedarikçi kartı 404. Eksik taslak tarafı 409. | `T14-MIGRATION[existing]`, `T14-E-DOC[invoice,retry]`, `T14-AUTH` |
| [Fiş ayarları ve baskı](../../src/web/app/panel/belgeler/receipt-preview.tsx) | Yönetici, seçili şube, mağaza adı, iletişim, PNG/JPEG logo, 58/80 mm veya A4 ve 9–18 pt. Önizleme, kaynak işlem referansı. | Şube ayarı ve tarayıcı baskı önizlemesi. Raster logo 100 KB’a kadar. Geçersiz ayar 400, kapsam dışı işlem 404. 58/80 mm genişlik Chrome çıktısına uygulanır. | `T14-RECEIPT[25USD@34,1000TRY,650TRY]`, `PANEL-11[1366x768]` |
| [Satış ve cari fişleri](../../src/api/Documents/ReceiptStore.cs) | Tamamlanmış satış veya cari tahsilat/tedarikçi ödemesi referansı. | Kaydedilmiş ürünler ve tutarlar, ödeme birimleri, tarih ve borç kaynağı. Satıştaki ilk cari borç korunur, tahsilat ayrı fişe çıkar. Tedarikçi fişi alımın kayıtlı satırlarını ve ödeme sonrasındaki kaynak borcunu gösterir. Has gram ödemesinde TL karşılığı veya fiziksel parti bilgisi gelir. Fiş okuma ve yazdırma ticari yazım yapmaz. Satış detayının mevcut kapsamı takası dışarıda bırakır. | `T14-RECEIPT[*]`, `PANEL-11[1366x768]` |
| [E-belge API](../../src/api/Documents/DocumentEndpoints.cs), [sağlayıcı arayüzü](../../src/api/Documents/DocumentProvider.cs) ve [panel](../../src/web/app/panel/belgeler/e-documents.tsx) | Şube yöneticisi, tamamlanmış satış referansı, test e-Fatura veya e-Arşiv türü ve tamamlanmış taraf bilgileri. | Taslak UUID’si, düzenleme tarihi, taraflar ve kayıtlı tutarlar sabitlenir. Bir satışın bir test belgesi olur. Zaman aşımı belirsiz olarak kaydedilir. Gönderim denemesi UUID ile sorgudan sonra yapılır. Sağlayıcı reddinde tekrar, gönderimden sonra iptal ve kaydedilmiş ticari iadeye bağlı belge iadesi çalışır. Başka türle ikinci taslak veya eksik taraf 409, şube dışı 404. Hata, sorgu ve tekrar ticari kayıt yazmaz. | `T14-E-DOC[*]`, `T14-AUTH`, `PANEL-11[1366x768]` |
| [Gelen tedarikçi belgesi](../../src/api/Documents/DocumentStore.cs) | Teslim alınan alış ve sentetik gelen faturanın UUID’si, numarası, tarihi ve TL toplamı. | Belge tedarikçi ve alışa bağlanır. Aynı istek aynı bağı döndürür. Farklı tutar, aynı alışa ikinci belge veya aynı tedarikçi/numaranın yeniden kullanılması 409. Geçersiz alan 400, şube dışı ya da henüz teslim edilmemiş alış 404. | `T14-INCOMING[3200TRY]`, `PANEL-11[1366x768]` |
| [014 migration](../../db/migrations/014_trade_documents.sql) | Boş veritabanında 001–014. Mevcut kurulumda 013 sonrası 014. | Beş şube kapsamlı RLS tablosu ve bileşik şube yabancı anahtarları. 013 satışları ve cari kartlar özgün tutarlarıyla okunur. | `T14-MIGRATION[empty]`, `T14-MIGRATION[existing]`, `T14-AUTH` |

## Entegratör ve belge alanları

| Kaynak | Doğrulanan bilgi |
| --- | --- |
| [İzibiz e-Fatura test ve entegrasyon kılavuzu](https://dev.izibiz.com.tr/guide/e-fatura-baslarken/e-fatura-genel-bilgilendirme?lang=en) · [UBL-TR Alıcı Tarafı](https://dev.izibiz.com.tr/resource/BELGELER/UBL-TR%20Fatura%20-%20V%201.0.pdf#page=24) | Test servisi ve kimlik doğrulama, gönderici/alıcı kimliği ve etiketleri, adres ve vergi dairesi, alıcı için posta kutusu seçimi, UBL-TR ve XSLT gereksinimi. Paneldeki biçim kontrolü sentetik girdiler için uzunluğu ve alan bütünlüğünü denetler. Mükellef/etiket kaydı ve kimlik doğrulaması sağlayıcı kabulüne bağlıdır. |
| [İzibiz durum sorgulama](https://dev.izibiz.com.tr/soap/efatura-soap-webservice/einvoicews/fatura-durum-sorgulama-getinvoicestatusall?lang=en) · [Gelen e-Fatura](https://dev.izibiz.com.tr/endpoint/einvoice-v1-api/incoming-invoice-list?lang=en) | Sağlayıcı belge UUID’si, numarası, yön ve durum bilgisi. Test paneli bu kimlikleri ayrı gösterir. |
| [GİB e-Fatura Özel Entegrasyon Kılavuzu](https://ebelge.gib.gov.tr/dosyalar/kilavuzlar/e-Fatura_Uygulamasi_Ozel_Entegrasyon_Kilavuzu_v1.12.pdf) · [GİB e-Arşiv Teknik Kılavuzu v1.18](https://ebelge.gib.gov.tr/dosyalar/kilavuzlar/e-Arsiv_Teknik_Kilavuzu_V.1.18.pdf) | e-Fatura UBL-TR, e-Arşiv için `EARSIVFATURA` profili, UUID, düzenleme tarihi, gönderim şekli, vergi ve toplam alanları, doğrulama ve imza gereksinimleri. Bu adım, saklanan taraf, satır, tarih, para birimi ve işlem tutarlarının sentetik önizlemesini kapsar. |

**Gerçek sağlayıcı kabulü · Bloke.** Çalışma alanında yetkili İzibiz test hesabı ve onaylı kuyumculuk belge örneği bulunamadı. Sentetik adaptör yalnız `Testing` ortamında açıkça yapılandırıldığında etkinleşir. UBL-TR üretimi, sağlayıcıya gönderim ve gelen kutusu çekimi kapalıdır. Sağlayıcı kabulü için yetkili test hesabı ve kuyumculuk senaryolarına ait onaylı örnekler gerekiyor. Örneklerin satış ve iade için metal/işçilik ayrımını, matrah ve varsa istisnayı, belge tipi/profilini ve e-Arşiv teslim şeklini göstermesi gerekiyor. Kimlik ve erişim bilgileri proje dosyalarına eklenmeden sağlanmalı.

## Manuel kabul

### Terminal 1 · Derleme

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

### Terminal 2 · Mevcut başlatıcı

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual --documents
```

Başlatıcı yalnız kendisine ait Bilsoft süreçlerini standart portlardan kaldırır ve geçici veri tabanında dört parçalı teslim edilmiş alış, iki tamamlanmış satış, 300 TL tedarikçi ödemesi ve 250 TL müşteri tahsilatı oluşturur. Terminalde **Karma satış**, **İkinci satış** ve **Tedarikçi alımı ve ödeme** için doğrudan adresler çıkar. Yeniden başlatınca bu adresler değişir.

### Terminal 3 · Normal Chrome

```sh
curl -fsS http://127.0.0.1:5080/health/ready
open -a "Google Chrome" http://127.0.0.1:3000/panel
```

**Giriş yap → İşletme Yöneticisi → demo**. Sentetik oturumda bu tek hesap gösterilir ve parola gerekmez. [Mağaza Özeti](http://127.0.0.1:3000/panel) · [Hızlı Satış](http://127.0.0.1:3000/panel/satis) · [Cari Hesaplar](http://127.0.0.1:3000/panel/cari) · [Belge Ayarları](http://127.0.0.1:3000/panel/belgeler) · [Kasa](http://127.0.0.1:3000/panel/kasa) · [API hazırlığı](http://127.0.0.1:5080/health/ready)

| Kimlik | Tıklama ve girdi | Beklenen |
| --- | --- | --- |
| `M11-01` | **Belge Ayarları** → mağaza adı, iletişim, logo, kâğıt ve yazı boyutunu düzenle → **Ayarları kaydet**. | Yeniden açıldığında demo şubesinin ayarı ve fiş önizlemesi aynı değerleri taşır. |
| `M11-02` | Başlatıcıdaki **Karma satış** adresi → **Satış fişi önizle → Yazdır**. | İki satır, her biri 1.250 TL. 25 USD = 850 TL, 1.000 TL nakit, 650 TL ilk cari borç ve toplam 2.500 TL. Çıktıda **Bilgi fişi · Mali belge yerine geçmez**. Yazdırma önizlemesini kapatınca stok ve bakiyeler aynı. |
| `M11-03` | Aynı satış → **e-Fatura / e-Arşiv → e-Arşiv Fatura → Taslağı oluştur ve önizle → Test belgesini gönder**. Ardından **Durumu sorgula** veya **Tekrar dene**. | **TEST BELGESİ**, kayıtlı alıcı/düzenleyen ve 2.500 TL. İlk gönderim belirsiz, sorgu/tekrar aynı UUID ve tek test belge numarasını döndürür. Yeniden yüklemede aynı belge görünür. |
| `M11-04` | Başlatıcıdaki **İkinci satış** adresi → **e-Fatura / e-Arşiv → e-Fatura → Taslağı oluştur ve önizle**. İsterseniz gönderip sorguladıktan sonra **Test belgesini iptal et** ile onaylayın. | İkinci satışa ait 1.250 TL test e-Fatura taslağı, gönderim sonrası aynı UUID ve iptal seçilirse **İptal edildi**. |
| `M11-05` | **Cari Hesaplar** → **Belge Test Müşterisi** → **Müşteri belge bilgileri** veya ekstrede **Tahsilat fişi önizle**. | Müşteri kartı bireysel açılır ve kurumsal tür seçilebilir. Tahsilat fişinde 250 TL ve bu hareket sonrası 400 TL kaynak borcu vardır. |
| `M11-06` | Başlatıcıdaki **Tedarikçi alımı ve ödeme** adresi → **Ödeme fişi önizle**. Ardından alış detayında **Gelen e-belge**. UUID `10000000-0000-4000-8000-000000000011`, numara `TEST-ALIS-11`, tarih `2026-12-09`, tutar `3200,00` → **Test belgesini alışa bağla**. | Dört satır, 3.200 TL alış, 300 TL ödeme ve 2.900 TL kalan borç. Gelen belge test etiketi, belge UUID’si ve alış referansıyla listelenir. |
| `M11-07` | Gönderilmiş ve iptal edilmemiş karma satış detayında **Tam iadeyi onayla** → e-belge bölümünde **Test belgesi iadesini işle**. | Ticari iade stok, kasa ve cariye kendi hareketlerini yazar. Belge iadesi aynı iade referansını gösterir. |

**Kullanıcı manuel kabulü · Çalıştırılmadı.** Kullanıcı bildirimi bekleniyor. Çıkış kodu ve süre uygulanamaz.

## Otomatik doğrulama

| Kontrol | Son durum | Beklenen ve gözlenen | Koşu kaydı |
| --- | --- | --- | --- |
| 014 boş ve mevcut migration | Geçti | Boş zeminde beş RLS tablosu. 013 zemininde satış, cari ve hareketler korundu. Eski müşteri bireysel açıldı. | [T14 kimlikleri ve logları](../../artifacts/panel-11/postgres-attempt-2/index.json) |
| Fiş ve test e-belgesi | 8 Geçti | Özgün kur/tutar, cari fişler, gönderim reddi, zaman aşımı ve UUID ile bulma, tekrar, iptal, iade, gelen belge bağı ve şube erişimi doğrulandı. | [T14 kimlikleri ve logları](../../artifacts/panel-11/postgres-attempt-2/index.json) |
| 09C çok parçalı alış ve satış | 13 PostgreSQL, 2 Chrome Geçti | Alış teslimi ve tedarikçi iadesi, barkodlu sepet, yarış, tam iade ve ara hatada geri alma geçti. | [PostgreSQL](../../artifacts/panel-11/regression-09c-attempt-1/index.json) · [Chrome](../../artifacts/panel-11/browser-attempt-2/index.json) |
| 10 ödeme ve iade | 27 PostgreSQL, 2 Chrome Geçti | Döviz, karma ödeme, özgün tutarlı iade, POS ve has gram kapama geçti. | [PostgreSQL](../../artifacts/panel-11/regression-10-attempt-1/index.json) · [Chrome](../../artifacts/panel-11/browser-attempt-2/index.json) |
| `PANEL-11[1366x768]` | Geçti | Tek sentetik yönetici, 80 mm Chrome baskısı, iki belge türü, zaman aşımında aynı UUID, şube ayarı, müşteri ve tedarikçi fişi, gelen belge bağlantısı. | [Chrome kayıtları](../../artifacts/panel-11/browser-attempt-2/index.json) |
| `T14-BUILD[api]`, `T14-BUILD[web]` | Geçti | API/test hostu ve Next.js üretim derlemesi çıkış 0. | [Derleme](../../artifacts/panel-11/build-attempt-1/index.json) |
| `T14-READY[3000,5080]` | Geçti | Standart portlarda Belge Ayarları ve API hazırlığı HTTP 200, geçici PostgreSQL hazır. | [Hazırlık](../../artifacts/panel-11/manual-ready-attempt-1/index.json) · [Başlatıcı](../../artifacts/panel-11/manual-standard-attempt-1/launcher.log) |
| `T14-PROVIDER[Izibiz-test]` | Bloke | Yetkili test hesabı ve onaylı kuyumculuk belge örneği gerekiyor. Gerçek sağlayıcı çağrısı yapılmadı. Komut, çıkış kodu ve süre uygulanamaz. | [Entegratör ve belge alanları](#entegratör-ve-belge-alanları) |

İlk boş şema denemesinde sandbox PostgreSQL paylaşımlı belleğini engelledi. İlk Chrome denemesinde test belge türü etiketi açıkça seçilemedi ve baskıdaki adet biçimi hatalıydı. Etiket, adet ve baskı sayfa ölçüsü düzeltildi. Ayrı kanıt yolları ve gerçek süreç sonuçları korundu. [İlk migration](../../artifacts/panel-11/probe-attempt-1/index.json) · [İlk Chrome](../../artifacts/panel-11/browser-attempt-1/index.json) · [Birleşik koşu kaydı](../../artifacts/panel-11/kosular.md)
