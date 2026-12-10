# 13 · Emanet, tamir, atölye ve özel sipariş

## İşlevler ve hata davranışı

| İşlev | Girdi | Çıktı ve hata davranışı | Test |
| --- | --- | --- | --- |
| [Emanet kabul ve teslim](../../src/api/Workshop/WorkshopStore.cs) · [Fiş kaynağı](../../src/api/Documents/ReceiptStore.cs) · [Panel](../../src/web/app/panel/atolye/job-forms.tsx) | Müşteri, ürün açıklaması, adet, isteğe bağlı tartım, teslim alan ve not. Metal gram verilirse fiziksel gram ve 1–1000 milyem gerekir. İşlem tarihi ve kaydeden kullanıcı oturumdan alınır. Fiziksel teslimde teslim alan ve açıklama girilir. | Kabul ve teslim olayları aynı emanet kaydına bağlıdır. İki fiş de şube şablonuyla açılır. Satılabilir stok, altın kasası, TL kasa ve cari bakiye değişimi sıfırdır. Geçersiz girdi 400, ikinci teslim 409. Emanet fiziksel teslimle kapanır. | `T13-CUSTODY[3.250g,3.000g,585]`, `PANEL-13[1366x768]` |
| [Tamir ve tahsilat](../../src/api/Workshop/WorkshopStore.cs) · [Kasa yazımı](../../src/api/Cash/CashStore.cs) | Müşteri, parça, teslim alan ve tamir bedeli. Atölye ve hazır olaylarında parçayı teslim alan kişi, işlem açıklaması ve fiziksel teslimde alıcı. Ücretli tamirde hazır durumundayken ekranda görülen bedelin onayı. | Kabul → atölye → hazır → fiziksel teslim. Her olay kullanıcı, zaman ve açıklama içerir. Bedel ve tahsilat ayrıdır. Ücretli tamir tahsil edildikten sonra teslim edilir. Ücretsiz tamir tesliminde kasa hareketi yoktur. Geçersiz geçiş ya da değişen tutar 409. Kapanan kayıt aynı ekranda geçmişten bulunur. | `T13-REPAIR[350TRY]`, `T13-REPAIR[0TRY]`, `T13-ROLLBACK[repair]` |
| [Hurda gönderimi ve dönüş](../../src/api/Workshop/ConversionStore.cs) · [Altın miktarı](../../src/api/Gold/GoldStore.cs) · [Stok girişi](../../src/api/Inventory/InventoryStore.cs) | 08’den kaynak parti, hedef atölye veya eritme, teslim alan, gönderilen metal gram ve açıklama. Dönüşte ürün kartı ve tartım ile en fazla 50 barkodlu parça, işçilik, has gram fire ve gerekçesi. | Gönderilen has gram kasadan çıkar ve dönüşümde bekler. Kaynakta kalan ve bekleyen has gram ayrı görünür. Dönüşte barkodlar ve stok hareketleri kaynak partiye bağlanır. Dönen has gram + fire = gönderilen has gram. İşçilik tutarı dönüşüm kaydında saklanır. Miktar aşımı, tekrar gönderim, ikinci dönüş ve mutabakat farkı 409. Gerekçesiz fire 400. | `T13-CONVERSION[1.500000g,0.075000g]`, `T13-MIGRATION[existing]` |
| [Özel sipariş ve kapora](../../src/api/Workshop/WorkshopStore.cs) · [Müşteri detayı](../../src/web/app/panel/atolye/customer-orders.tsx) | Müşteri, ürün talebi, hedef tarih, anlaşılan bedel, isteğe bağlı nakit kapora. Hazır ve teslim açıklamaları. Teslim veya iptalde ekranda görülen nakit tutarının onayı. | Kapora ilk kayıtla aynı işlemde kasaya girer. Teslimde yalnız kalan tutar alınır. Yetkili iptalde nakit iade kaynak kaporaya bağlanır ve kalan tutar sıfırlanır. Cari kart sipariş durumunu ve kalan tutarı gösterir. Ticari kasa hareketleri tamir veya sipariş kaydına açılır. Kasa kapalı, tutar değişmiş, iade nakdi yetersiz ya da sipariş zaten kapanmışsa 409. | `T13-ORDER[2500TRY,500TRY]`, `T13-CANCEL[500TRY]`, `T13-RACE[delivery,2000TRY]`, `PANEL-13[1366x768]` |
| [Şube yetkisi ve 017 migration](../../db/migrations/017_workshop.sql) · [İşlem uçları](../../src/api/Workshop/WorkshopEndpoints.cs) | Doğrulanmış şube oturumu. Müşteri işlemleri için cari yönetimi, tahsilat için ayrıca tahsilat izni, sipariş iptali için iade izni, hurda dönüşümü için altın yönetimi ve stok giriş izni. | Şube üyeleri kendi şubelerini okur. Oturumsuz 401, yazım yetkisi eksikse 403, yanlış şube 404. 017, mevcut 016 şemasını genişletir. Olay, hareket ve ödeme yazımları ortak şube kilidi altında tek işlemde tamamlanır. Aynı istek anahtarıyla aynı işlem güvenle tekrar okunabilir. Veritabanı yazım hatası 503 döndürür ve ara yazımlar geri alınır. | `T13-AUTH[branch-2]`, `T13-MIGRATION[empty]`, `T13-MIGRATION[existing]`, `T13-ROLLBACK[deposit]`, `T13-ROLLBACK[balance]`, `T13-ROLLBACK[refund]`, `T13-ROLLBACK[repair]` |

## Otomatik doğrulama

- **13 API ve migration** · 14/14 geçti. İki eşzamanlı teslim isteği 201 ve 409 döndü. Kapora ve kalan ödeme için iki kasa satırı ve toplam 2.500,00 TL tahsilat oluştu. Dört ayrı kasa yazım hatası kalıcı kayıt bırakmadı. [Son koşu](../../artifacts/panel-13/api-attempt-2/index.json)
- **13 Chrome** · Tek İşletme Yöneticisiyle emanet kabul ve teslim fişleri, müşteri kartındaki 2.000,00 TL kalan ve teslimden sonraki iki tahsilat satırı geçti. [Son koşu](../../artifacts/panel-13/browser-attempt-2/index.json)
- **08 hurda** · 28 API ve 4 Chrome regresyonu geçti. [Koşu](../../artifacts/panel-13/regression-08-attempt-1/index.json)
- **11 fiş ve e-belge** · 10 API ve 1 Chrome regresyonu geçti. [Koşu](../../artifacts/panel-13/regression-11-attempt-1/index.json)
- **12 rapor** · 11 API ve 2 Chrome regresyonu geçti. [Koşu](../../artifacts/panel-13/regression-12-attempt-1/index.json)

Her testin kimliği, beklentisi, gözlemi, tam komutu, çıkış kodu, ortamı, kaynak kümesi ve süre bilgisi kanıt kaydında yer alır. İlk PostgreSQL denemelerinde macOS paylaşımlı belleği engelledi. İzinli geçici kümede koşular tamamlandı. İki sipariş kontrolünde rapor yanıtının `data` alanı, bir Chrome denemesinde müşteri seçicisi düzeltildi. [Tüm denemeler ve kanıtlar](../../artifacts/panel-13/kosular.md)

## Manuel kabul

Manuel kabul kullanıcıya aittir. Her örneği bağımsız çalıştırmak için arada başlatıcıyı durdurup yeniden açın. Başlatıcı yeni sentetik veritabanı kurar. Standart portlarda önceki Bilsoft başlatıcısı varsa onu sahiplik denetimiyle kapatır. Başlatmadan önce eski geçici oturumda ihtiyacınız olan veriyi alın.

### Terminal 1 · Derleme gerektiğinde

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
dotnet restore tests/Bilsoft.Kuyumculuk.PriceTests.csproj --locked-mode
dotnet build tests/Bilsoft.Kuyumculuk.PriceTests.csproj -c Release --no-restore
npm --prefix src/web ci
npm --prefix src/web run build
```

### Terminal 2 · Mevcut manuel başlatıcı

```sh
cd /Users/yigitata/Desktop/BilsoftKuyumculuk
python3 -B tests/e2e/panel_fixture.py --manual --store-day
```

### Terminal 3 · API ve normal Chrome

```sh
curl --fail --silent --show-error http://127.0.0.1:5080/health/ready
open -a "Google Chrome" http://127.0.0.1:3000/panel/atolye
```

**Giriş yap → İşletme Yöneticisi** ile giriş yapın ve **demo** şubesini seçin. Her temiz ortamda **Cari Hesaplar → Yeni cari kart** bölümünden ilgili sentetik müşteri kartını açın. **Kasa** ekranında **2.000,00 TL** açılış yapın. Hurda örneğine kadar satılabilir stok ve altın kasası sıfırdır.

[Emanet ve Atölye](http://127.0.0.1:3000/panel/atolye) · [Cari Hesaplar](http://127.0.0.1:3000/panel/cari) · [Stok](http://127.0.0.1:3000/panel/stok) · [Hurda ve Altın Kasası](http://127.0.0.1:3000/panel/altin) · [Kasa](http://127.0.0.1:3000/panel/kasa) · [Raporlar](http://127.0.0.1:3000/panel/raporlar)

### M13-01 · Emanet

1. **Sentetik Emanet Müşterisi** kartını seçin. **Emanet** bölümünde açıklama **Sentetik kolye**, adet **1**, teslim alan **Sentetik görevli**, fiziksel gram **3,250**, metal gram **3,000**, milyem **585**, not **Kolye emanet alındı** ile kaydedin. **Kabul fişi** önizlemesinde müşteri, adet, ağırlık, teslim alan ve tarih görünür.
2. Kaydı ikinci Chrome sekmesinde de açık bırakın. İlk sekmede teslim alan **Sentetik Emanet Müşterisi**, açıklama **Kolye elden verildi** yazıp **Emaneti teslim et** seçin. **Teslim fişi** asıl emanet referansını gösterir. Diğer sekmede aynı teslimi deneyin. **Bu işlem kaydın mevcut durumunda yapılamaz** uyarısı görünür. Yenilenen kayıtta yalnız bir teslim olayı kalır.
3. Her iki adımda satılabilir stok **0**, altın kasası **0,000000 has g**, TL kasa **2.000,00 TL** ve kasa hareketi **0**. Sipariş yoktur.

### M13-02 · Ücretli tamir

1. **Sentetik Tamir Müşterisi** için **Tamir** bölümünde açıklama **Sentetik bilezik klipsi**, adet **1**, teslim alan **Sentetik görevli**, bedel **350,00 TL** ile kayıt açın.
2. **Atölyeye gönder** adımında sorumlu **Sentetik usta**, açıklama **Klips tamiri**. **Parça kimde** alanında usta görünür. **Teslime hazır kaydet** adımında teslim sorumlusu **Sentetik tezgâh**, açıklama **Klips değiştirildi**.
3. Açıklama **Tamir nakit tahsil edildi** ve ekrandaki **350,00 TL** ile **Tamir bedelini tahsil et**. Ardından teslim alan **Sentetik Tamir Müşterisi**, açıklama **Bilezik elden verildi** ile **Tamiri teslim et**. **Kapanan kayıtlar** filtresinde tamir görünür.
4. Satılabilir stok **0**, altın kasası **0,000000 has g**, TL kasa **2.350,00 TL** ve tek **350,00 TL** kasa hareketi. Hareket tamir kaydına bağlıdır. Sipariş yoktur.

### M13-03 · Hurda dönüşümü

1. **Sentetik Hurda Müşterisi** kartı açın. **Stok → Ürün kartı aç** üzerinden SKU **DEMO-13-HURDA**, ad **Sentetik atölye parçası**, kategori **Kolye ucu**, milyem **750**, satış fiyatı **1.000,00 TL** olan kartı oluşturun.
2. **Hurda ve Altın Kasası → Nakit hurda alımı** ile fiziksel **2,750 g**, metal **2,500 g**, **750 milyem**, anlaşılan bedel **800,00 TL** girin. **Hesabı göster → Hurda alımını onayla**. Altın kasası **1,875000 has g**, TL kasa **1.200,00 TL**, stok **0**.
3. **Hurda dönüşümü → Hurda gönderimi** bölümünde kaynak partiyi seçin. Hedef **Atölye**, gönderilen metal **2,000 g**, teslim alan **Sentetik atölye**, açıklama **İki parça üretim**. Gönderilen ve bekleyen **1,500000 has g**, elde ve altın kasasında **0,375000 has g**, stok **0**.
4. Dönüşüm kaydında iki parça ekleyin. Her ikisi için **DEMO-13-HURDA**, fiziksel **0,950 g**, metal **0,950 g**. İşçilik **120,00 TL**, fire **0,075000 has g**, gerekçe **Sentetik tartım farkı**, teslim açıklaması **İki yeni parça teslim alındı**. **Dönen parçaları stoka al** seçin.
5. İki barkodun her biri **0,712500 has g**. Mutabakat **0,375000 elde + 1,425000 yeni stok + 0,075000 fire = 1,875000 has g**. Bekleyen **0,000000 has g**, satılabilir stok **2**, altın kasası **0,375000 has g**, TL kasa **1.200,00 TL**. Sipariş yoktur.

### M13-04 · Özel sipariş teslimi

1. **Sentetik Sipariş Müşterisi** için **Özel sipariş** bölümünde **Sentetik ölçülü yüzük**, hedef **20.12.2026**, bedel **2.500,00 TL**, kapora **500,00 TL** girin. Kasa **2.500,00 TL**, müşteri detayında **Sipariş alındı** ve **2.000,00 TL** kalan görünür.
2. Açıklama **Yüzük hazır** ile **Siparişi hazır kaydet**. Açıklama **Yüzük teslim edildi** ile **Siparişi teslim et** seçin. Önceden gösterilen nakit tutar **2.000,00 TL** olmalıdır.
3. **Müşteriye teslim edildi**, kalan **0,00 TL**, net tahsilat **2.500,00 TL** ve kasa **4.500,00 TL**. Kasa hareketleri kapora **500,00 TL** ve kalan **2.000,00 TL**. Satılabilir stok **0**, altın kasası **0,000000 has g**.

### M13-05 · Özel sipariş iptali ve kapora iadesi

1. Ayrı temiz ortamda **Sentetik İptal Müşterisi** için **Sentetik iptal yüzüğü**, hedef **20.12.2026**, bedel **2.500,00 TL**, kapora **500,00 TL** ile sipariş açın. Kasa **2.500,00 TL**, kalan **2.000,00 TL**.
2. Sipariş kaydındaki **İşlem → Siparişi iptal et** seçeneğini açın. **500,00 TL** kapora iadesini kontrol edin, açıklamaya **Müşteri talebiyle iptal** yazıp onaylayın.
3. Sipariş **İptal edildi**, kalan ve net tahsilat **0,00 TL**, kasa **2.000,00 TL**. İade satırı ilk **500,00 TL** kaporanın referansını gösterir. Satılabilir stok **0**, altın kasası **0,000000 has g**.

| Kimlik | Durum | Beklenen | Gözlenen | Koşu kaydı |
| --- | --- | --- | --- | --- |
| `M13-01[1 kolye]` | Çalıştırılmadı | İki fiş, ikinci teslim reddi, stok ve kasalar sabit. | Kullanıcı kabulü bekleniyor. | Komut, çıkış kodu ve süre uygulanamaz. |
| `M13-02[350TRY]` | Çalıştırılmadı | Atölye ve teslim geçmişi, tek 350 TL tahsilat. | Kullanıcı kabulü bekleniyor. | Komut, çıkış kodu ve süre uygulanamaz. |
| `M13-03[1.500000g,0.075000g]` | Çalıştırılmadı | İki barkodlu parça ve has gram mutabakatı. | Kullanıcı kabulü bekleniyor. | Komut, çıkış kodu ve süre uygulanamaz. |
| `M13-04[2500TRY,500TRY]` | Çalıştırılmadı | 500 TL kapora, 2.000 TL tek kalan tahsilat. | Kullanıcı kabulü bekleniyor. | Komut, çıkış kodu ve süre uygulanamaz. |
| `M13-05[500TRY]` | Çalıştırılmadı | 500 TL kaynak kaporaya bağlı iade. | Kullanıcı kabulü bekleniyor. | Komut, çıkış kodu ve süre uygulanamaz. |
