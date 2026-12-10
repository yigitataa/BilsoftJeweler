# Dolu kuyumcu demo mağazası

**Sedefhan Kuyumculuk** iki şubeli perakende mağaza senaryosudur. `demo` merkez, `demo-a-ek` ek şubedir. Katalogda 14/18/22 ayar takılar, 925 gümüş, ziynet ve külçe altın vardır. Müşteri ve tedarikçi adları kurgusaldır. Fiyat ve miktarlar bu demo mağazasına ait örnek değerlerdir.

## Çalıştırma

~~~sh
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release
npm --prefix src/web run build
python3 -B tests/e2e/panel_fixture.py --retail-demo
~~~

Normal Chrome'da [Mağaza Özeti](http://127.0.0.1:3000/panel) adresini aç. **Giriş yap → İşletme Yöneticisi** ile iki şubeyi seçebilirsin. Web 3000 ve API 5080 portlarını kullanır. Dolu ortam önceki Bilsoft test oturumunun yerine açılır. Önceki geçici test oturumunda saklamak istediğin kayıtlar varsa durdurmadan önce yedekle. `Ctrl+C` geçici test veritabanını kapatır. Bir sonraki başlatma mağazayı baştan oluşturur. Arada elle eklediğin işlemler o oturuma aittir.

Açık panel oturumuna dokunmadan geçici portlarda tekrar doldurma ve mutabakat:

~~~sh
python3 -B tests/e2e/panel_fixture.py --check-retail-demo
~~~

## Veri kapsamı

119 günlük geçmiş ve bugünün açık kasaları oluşturulur. Geçmişte pazar günleri kapalıdır. Dolu ortam çok satırlı alış ve satışları, nakit, POS, taksit, veresiye, kısmi tahsilat, iade, hurda, atölye işleri, transfer, sayım ve test belgeleri içerir. Aynı gün tekrar kurulumda hacim ve sentetik fiyat modeli aynıdır. İşlem kimlikleri ve zaman damgaları yeniden üretilir.

10 Aralık 2026 koşusu, 13 Ağustos–10 Aralık aralığını kapsadı.

| Veri | Merkez | Ek şube |
| --- | ---: | ---: |
| Ürün kartı | 60 | 42 |
| Satılabilir fiziksel parça | 267 | 196 |
| Satılabilir fiziksel ağırlık | 1.481,679 g | 1.086,877 g |
| Satılabilir stokta has gram | 1.148,767415 g | 861,854304 g |
| Geçmişte teslim alınan parça | 924 | 520 |
| Müşteri | 150 | 75 |
| Tedarikçi | 12 | 7 |
| Alış belgesi | 50 | 44 |
| Satış / satır | 568 / 663 | 289 / 338 |
| Tam iade | 9 | 9 |
| Kapanmış kasa günü | 102 | 102 |
| Kasa/ödeme raporu hareketi | 776 | 455 |
| Cari hareket | 234 | 163 |
| Hurda alımı | 18 | 18 |
| Emanet, tamir ve sipariş | 33 | 33 |
| Test e-belgesi | 10 | 10 |
| İşlem dönemi net satış | 16.851.900,00 TL | 8.120.850,00 TL |

## Manuel tasarım ve işlev senaryoları

| Kimlik | Ekran ve adım | Beklenen |
| --- | --- | --- |
| RETAIL-UI-01 | Mağaza Özeti'nde `demo` ve `demo-a-ek` arasında geçiş yap. | Her şubenin bugünkü alımı, satışı, kasası ve son işlemleri farklı görünür. Son işlem kaynak kayda açılır. |
| RETAIL-UI-02 | Satış ve İade raporunda günlük, Ekim 2026 ve yıllık dönemleri karşılaştır. | Çok parçalı satış tek işlem sayılır. Brüt satış eksi iadeler net satışı verir. İadeden asıl satışa gidilebilir. |
| RETAIL-UI-03 | Stok'ta alyans, bilezik, ziynet ve gümüşü filtrele. Satılabilir bir parçanın etiketini aç. | Farklı milyem ve gramajlar görünür. Etiket barkodu doğru fiziksel kayda bağlıdır. |
| RETAIL-UI-04 | Cari Hesaplar'da vadeli alımı ve ödemesi olan bir tedarikçi, kısmi tahsilatı olan bir müşteri aç. | Kalan borç, alış, satış, ödeme veya tahsilat hareketinden izlenebilir. |
| RETAIL-UI-05 | Kasa ve Ödeme raporunda çok günlük dönem seç. Merkezde bugünün USD/EUR hareketlerini incele. | TL nakit ile POS ayrı. USD, EUR ve has gram kendi birimlerinde görünür. Gün kapanışı açılabilir. |
| RETAIL-UI-06 | Hurda ve Altın Kasası ile Atölye ekranlarında hurda alımı, emanet, tamir ve kaporalı siparişi incele. | Müşteriye ait parça satılabilir stoğa karışmaz. Bekleyen ve tamamlanan işler ayırt edilebilir. |
| RETAIL-UI-07 | Stok işlemlerinde transferi ve sayım kayıtlarını kontrol et. | İki şubedeki transfer hareketi aynı belgeye gider. Merkezde onaylanan fark stok hareketine bağlıdır. |
| RETAIL-UI-08 | Belgeler'de taslak ve gönderim durumlarını incele. Satış detayından fişi aç. | Fiş aynı satış verisini gösterir. Önizleme sırasında kasa ve stok değişmez. |
| RETAIL-UI-09 | Uzun raporları 1366×768 ve 1920×1080'de aç. Kaydır, uzun ürün adlarını ve yüksek TL tutarlarını kontrol et. | Başlık, birim, tutar ve işlem bağlantısı okunur. Şube değişince eski şube verisi görünmez. |
| RETAIL-UI-10 | Mevcut bir parçayı barkodla bul. Sat, rapor satırını aç ve iade et. | Yeni satış günlük rapora yansır. İadede stok ve kasa hareketleri kaynak satışa bağlanır. |

Bu manuel kabul senaryoları kullanıcı koşusu için **Çalıştırılmadı** durumundadır. Çıkış kodu ve süre uygulanamaz.

## Otomatik doğrulama

`DEMO-DATA[119d,2branches]` üretilen satış, iade, alış, stok ve kasa günü sayaçlarını gerçek rapor uçlarıyla karşılaştırır. Aylık satış satırlarının varlığını ve başka işletme raporuna erişimin reddedildiğini de doğrular.

| Kimlik ve deneme | Durum | Beklenen ve gözlenen | Çıkış / süre | Kanıt |
| --- | --- | --- | --- | --- |
| DEMO-BUILD-SETUP[attempt-1] | Kaldı | Kanıt dizini önceden oluşturulduğu için derleme koşusu başlamadı. | 1 / 0,015 sn | [Başlatma kaydı](../../artifacts/retail-demo/build-attempt-1/harness.log) |
| DEMO-CLI | Geçti | İki demo seçeneği komut yardımında göründü. | 0 / 0,068 sn | [Komut yardımı](../../artifacts/retail-demo/cli-attempt-1/logs/DEMO-CLI.log) |
| DEMO-BUILD · ikinci deneme | Geçti | Release API ve test hostu derlendi. | 0 / 21,647 sn | [Derleme](../../artifacts/retail-demo/build-attempt-2/logs/DEMO-BUILD.log) |
| DEMO-DATA[119d,2branches] · ilk deneme | Kaldı | Kartlı satış önizlemesi 200 beklenirken eksik banka ve taksit alanları için 400 döndü. | 1 / 3,276 sn | [İlk deneme](<../../artifacts/retail-demo/data-attempt-1/logs/DEMO-DATA[119d,2branches].log>) |
| DEMO-DATA[119d,2branches] · ikinci deneme | Kaldı | Kasa kapanışında 200 beklenirken eksiye düşen nakit nedeniyle 400 döndü. | 1 / 7,109 sn | [İkinci deneme](<../../artifacts/retail-demo/data-attempt-2/logs/DEMO-DATA[119d,2branches].log>) |
| DEMO-DATA[119d,2branches] · üçüncü deneme | Geçti | İki şubenin raporları kaynak tutar ve adetlerle eşleşti. Başka işletme erişimi reddedildi. | 0 / 11,752 sn | [Üçüncü deneme](<../../artifacts/retail-demo/data-attempt-3/logs/DEMO-DATA[119d,2branches].log>) |
| DEMO-START[3000,5080] · ilk deneme | Bloke | Standart portlarda oturum açılması bekleniyordu. Otomatik onay incelemesi kullanım sınırına ulaştı ve komut çalıştırılmadı. | uygulanamaz | Uygulama koşusu yok. |
| DEMO-START[3000,5080] · ikinci deneme | Geçti | Yönetici girişi, 568 işlemli yıllık rapor ve kaynak satış bağlantısı tarayıcıda doğrulandı. | süreç açık / 27,167 sn tarayıcı akışı | [Başlatıcı](../../artifacts/retail-demo/standard-attempt-2/launcher.log) · [Tarayıcı gözlemi](../../artifacts/retail-demo/standard-attempt-2/browser.log) |
