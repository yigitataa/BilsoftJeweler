# Panel taslakları ve test sonuçları

24 ayrı kontrolün son koşusu geçti. Önceki denemelerle birlikte 42 koşu kaydedildi.

Temel commit `ee4b8c8` üzerine panel taslakları değişiklikleri uygulandı. Her denemenin bağlantısında tam komut, ortam, çıkış kodu, süre ve kanıt yolu yer alır. Testler macOS arm64 üzerinde Chromium 159, Playwright 1.65.1, geçici PostgreSQL 18.6 ve sentetik OIDC kullanıcılarıyla çalıştı. İlk derleme temel kayıt mekanizmasını, ikinci derleme kota ve yeniden deneme kontrollerini, üçüncü derleme ortak tartım formunu içerir. Denemeler geliştirme sırasındaki sürümlere aittir.

## Kapsam

[Oturum](../../../src/web/lib/panel-auth.ts) doğrulanmış kullanıcının sağlayıcı ve kullanıcı kimliğinden bir özet üretir. [Panel](../../../src/web/app/panel/panel-session.tsx) bu özeti ve şubeyi DraftScope bileşenine verir. Oturum doğrulanana kadar taslak açılmaz. Tarayıcı şube kaydına izin vermediğinde etkin seçim bellekte kalır. Oturum, stok ve yetki testleri bu akışları kapsar.

[Kayıt kodunda](../../../src/web/app/panel/panel-drafts.tsx) useDraftState bir ad, başlangıç değeri ve isteğe bağlı doğrulayıcı alır. Değer ile güncelleme işlevini döndürür. Geçersiz veri başlangıç değerine döner. Yazma hatasında sekme belleği ve uyarı kullanılır. DraftForm yalnızca belirtilen alanları geri getirir ve form sıfırlanınca kaydı siler. Satış ve stok testleri bozuk kayıt ve kota hatasını da sınar.

[Satış](../../../src/web/app/panel/satis/quick-sale.tsx) kayıtlı satırlardaki barkod ve sayısal değerleri denetler. Yanıtı kaybolan nakit satışta aynı içerikle yeniden onay verilirse aynı işlem anahtarı kullanılır. [Alış](../../../src/web/app/panel/cari/purchase-documents.tsx) ve [fiyat kuralında](../../../src/web/app/panel/fiyatlar/price-rule.tsx) eski sürümle sessizce yazma yapılmaz. [Raporlar](../../../src/web/app/panel/raporlar/reports.tsx) açıkça verilen bağlantı filtrelerine öncelik verir. Satış, alış, POS, fiyat ve rapor koşuları aşağıdadır.

usePrivateDraft kayıt adıyla geçici değer ve güncelleme işlevi verir. [Belge bilgileri](../../../src/web/app/panel/belgeler/document-settings.tsx), [ürün görselleri](../../../src/web/app/panel/stok/tv-editor.tsx) ve [CSV dosyaları](../../../src/web/app/panel/stok-islemleri/opening.tsx) aynı şube ve sekmedeki panel belleğinde kalır. Sayfa yenileme, şube değişimi ve çıkış bu belleği temizler. Belge, TV ve aktarım testleri normal kayıt akışını doğrular. Her özel alanın geçişte geri dönmesi ayrı ayrı denenmedi. Şifreler, oturum ve fiyat teklifi belirteçleri, ödeme ve iade onayları localStorage içine yazılmaz. Tarayıcıdaki kalıcı taslaklar şifrelenmez. Ortak cihazda aynı tarayıcı profiline erişebilen kişiler depolama alanını inceleyebilir.

## Taslağı geri yükleme

| Test ve kanıt | Durum | Çıkış | Süre (sn) | Beklenen | Gözlenen |
|---|---|---:|---:|---|---|
| [`PANEL-SALE[1366x768]` · sale-1](sale-1.log) | Geçti | 0 | 9.456 | Klavye barkodu, sabit fiyat, nakit satış, aynı anahtarla tekrar, tam iade ve kapalı kasada ret | Sepet ve yarım barkod Kasa geçişinde ve yenilemede korundu. Satıştan sonra sepet boş kaldı. |
| [`PANEL-SALE[1366x768]` · sale-2](sale-2.log) | Geçti | 0 | 9.419 | Klavye barkodu, sabit fiyat, nakit satış, aynı anahtarla tekrar, tam iade ve kapalı kasada ret | Sepet geri geldi. Yanıt kaybı ve yenileme sonrası aynı anahtar 200 döndürdü. Başarıda ve bozuk kayıtta sepet boş. |
| [`PANEL-STOCK[1366x768]` · stock-1](stock-1.log) | Geçti | 0 | 7.511 | Kalıcı kart, ağırlıkları ayrı tekil stok, Code 128 etiket ve barkod arama | Ürün formu ve SKU geri geldi. Kullanıcı ve şube ayrımı doğrulandı. |
| [`PANEL-STOCK[1366x768]` · stock-2](stock-2.log) | Geçti | 0 | 7.807 | Kalıcı kart, ağırlıkları ayrı tekil stok, Code 128 etiket ve barkod arama | SKU ve şube seçimi geri geldi. Başka kullanıcıya taşınmadı. Kota hatasında uyarı ve bellekten dönüş doğrulandı. |
| [`PANEL-ACCOUNTS[1366x768]` · accounts-1](accounts-1.log) | Kaldı | 1 | 13.038 | Cari kart, has gram, vadeli alım, ödeme, kısmi satış, tahsilat ve tam iade. | Alım 201 döndü. Bildirimin bağlantı içeren tam metni eşleşmedi. Yeni test barkodu ve stok bağlantısını birlikte arıyor. |
| [`PANEL-ACCOUNTS[1366x768]` · accounts-2](accounts-2.log) | Geçti | 0 | 6.042 | Cari kart, has gram, vadeli alım, ödeme, kısmi satış, tahsilat ve tam iade. | Müşteri ve 500 TL kısmi ödeme geri geldi. Tahsilat ve iade bakiyeleri doğru. |
| [`PANEL-09C-DAY[1366x768]` · purchase-1](purchase-1.log) | Kaldı | 1 | 13.291 | Dört parçalı alış, yinelenen barkod ve iki satırlı satış ile tam iade. | Test yenilemede kapanmasını beklediği bölümün açma düğmesini bulamadı. Artık açık bölümde belge kimliği kontrol ediliyor. |
| [`PANEL-09C-DAY[1366x768]` · purchase-2](purchase-2.log) | Geçti | 0 | 7.478 | Dört parçalı alış, yinelenen barkod ve iki satırlı satış ile tam iade. | Yerel dört satır ve kayıt sonrası sunucudaki belge seçimi geri geldi. Teslim ve iade tamamlandı. |
| [`PANEL-09C-DAY[1366x768]` · purchase-3](purchase-3.log) | Geçti | 0 | 8.061 | Dört parçalı alış, yinelenen barkod ve iki satırlı satış ile tam iade. | Yerel dört satır ve kayıt sonrası sunucudaki belge seçimi geri geldi. Teslim ve iade tamamlandı. |
| [`PANEL-10[mixed]` · mixed-1](mixed-1.log) | Geçti | 0 | 6.106 | İki parçalı karma satış, iki kayıtlı ödeme ve özgün tutarlı tam iade. | 25 USD ve 1.650 TL ile karma satış ve tam iade tamamlandı. |
| [`PANEL-10[mixed]` · mixed-2](mixed-2.log) | Geçti | 0 | 6.713 | İki parçalı karma satış, iki kayıtlı ödeme ve özgün tutarlı tam iade. | Yenilemeden sonra her iki ödeme satırı ve tutarlar doğru. Tam iade tamamlandı. |
| [`PANEL-10[POS]` · pos-1](pos-1.log) | Geçti | 0 | 6.504 | Kart, taksit ve komisyon önizlemesi ile POS onayı ve fiziksel kasa ayrımı. | Banka ve üç taksit geri geldi. Yenileme sonrası yeniden hesap ve POS onayı gerekti. |
| [`PANEL-10[POS]` · pos-2](pos-2.log) | Geçti | 0 | 7.454 | Kart, taksit ve komisyon önizlemesi ile POS onayı ve fiziksel kasa ayrımı. | Banka ve üç taksit geri geldi. Yenileme sonrası yeniden hesap ve POS onayı gerekti. |
| [`PANEL-GOLD-PURCHASE[1366x768]` · buy-1](buy-1.log) | Geçti | 0 | 4.376 | Nakit hurda alımı, ayrı has gram ve kaynaklı hurda çıkışı. | Müşteri, tartım ve alım türü yenilemede korundu. Hurda çıkışı kaydedildi. |
| [`PANEL-GOLD-TRADE[1366x768]` · gold-1](gold-1.log) | Kaldı | 1 | 12.454 | Takas önizlemesi, cari fark, tahsilat sonrası fiziki teyitli iade. | Takas seçilince müşteri sıfırlandı. Ortak tartım formu ile düzeltildi. |
| [`PANEL-GOLD-TRADE[1366x768]` · gold-2](gold-2.log) | Geçti | 0 | 5.311 | Takas önizlemesi, cari fark, tahsilat sonrası fiziki teyitli iade. | Takas türü, müşteri ve tartım yenilemede korundu. Teyitli iade yapıldı. |
| [`PANEL-12[states,branch-2]` · report-1](report-1.log) | Geçti | 0 | 5.023 | Raporun boş ve 503 durumları, tarih aralığı, yetkili ve yabancı şube. | Özel dönem, geçersiz tarih ve yabancı şube kontrolleri çalıştı. |
| [`PANEL-12[states,branch-2]` · report-2](report-2.log) | Geçti | 0 | 6.275 | Raporun boş ve 503 durumları, tarih aralığı, yetkili ve yabancı şube. | Kasa geçişinden sonra 1–7 Kasım 2026 tarihleri geri geldi. Yabancı şube reddedildi. |

## İşlem ve yetki kontrolleri

| Test ve kanıt | Durum | Çıkış | Süre (sn) | Beklenen | Gözlenen |
|---|---|---:|---:|---|---|
| [`PANEL-CASH[1366x768]` · cash-1](cash-1.log) | Geçti | 0 | 7.921 | Kalıcı açılış, nakit hareketleri, ayrı POS, sayım farkı ve kapanış | Kasa açılışı, hareketler, kapanış ve şube ayrımı doğrulandı. |
| [`PANEL-13[1366x768]` · job-1](job-1.log) | Kaldı | 1 | 15.331 | Tek yöneticiyle emanet kabul ve teslim fişleri, müşteri detayında sipariş ve kasa bağlantısı. | 3. şubenin alış kuru eksikti. Müşteri alanı devre dışı kaldı. |
| [`PANEL-13[1366x768]` · job-2](job-2.log) | Kaldı | 1 | 16.014 | Tek yöneticiyle emanet kabul ve teslim fişleri, müşteri detayında sipariş ve kasa bağlantısı. | Aynı eksik test verisi tekrarlandı. Üçüncü denemede 3. şubeye sentetik alış kuru verildi. |
| [`PANEL-13[1366x768]` · job-3](job-3.log) | Geçti | 0 | 7.582 | Tek yöneticiyle emanet kabul ve teslim fişleri, müşteri detayında sipariş ve kasa bağlantısı. | Emanet, tamir, hurda dönüşümü ve sipariş tamamlandı. |
| [`PANEL-13[1366x768]` · job-4](job-4.log) | Geçti | 0 | 10.287 | Tek yöneticiyle emanet kabul ve teslim fişleri, müşteri detayında sipariş ve kasa bağlantısı. | Emanet, tamir, hurda dönüşümü ve sipariş tamamlandı. |
| [`PANEL-13[1366x768]` · job-5](job-5.log) | Geçti | 0 | 7.569 | Tek yöneticiyle emanet kabul ve teslim fişleri, müşteri detayında sipariş ve kasa bağlantısı. | Emanet, tamir, hurda dönüşümü ve sipariş tamamlandı. |
| [`PANEL-14[1366x768,count]` · count-1](count-1.log) | Geçti | 0 | 3.675 | Normal Chrome yönetici ile barkod sayımı, tekrar uyarısı, bitirme ve ayrı stok onayı. | Sayım bittiğinde stok değişmedi. Onaydan sonra 3 parçadan 2 kaldı. |
| [`PANEL-14[1366x768,transfer]` · transfer-1](transfer-1.log) | Geçti | 0 | 3.588 | Normal Chrome yönetici ile kaynakta gönderim, yolda stok boşluğu ve hedefte aynı barkod. | Gönderilen barkod teslim sonrası yalnızca hedef şubede kaldı. |
| [`PANEL-14[1366x768,import]` · import-1](import-1.log) | Geçti | 0 | 3.986 | Normal Chrome yönetici ile dört CSV, yazımsız önizleme, açılış ve mükerrer paket. | Açılış kaydedildi. Tekrar edilen paket stok sayısını değiştirmedi. |
| [`PANEL-11[1366x768]` · doc-1](doc-1.log) | Geçti | 0 | 7.49 | Tek yönetici, satış fişi ve Chrome yazdırma çıktısı, test e-belgesi, tedarikçi fişi ve gelen belge bağlantısı. | Satış ve ödeme fişi, gelen test belgesi doğrulandı. |
| [`PANEL-11[1366x768]` · doc-2](doc-2.log) | Geçti | 0 | 8.45 | Tek yönetici, satış fişi ve Chrome yazdırma çıktısı, test e-belgesi, tedarikçi fişi ve gelen belge bağlantısı. | Satış ve ödeme fişi, gelen test belgesi doğrulandı. |
| [`P03-CONFLICT` · price-1](price-1.log) | Geçti | 0 | 5.71 | Eski sürüm 409. Taslak korunur ve güncel kural yüklendikten sonra yeniden onay gerekir. | Sürüm çakışması 409 döndü. Makas taslağı korundu ve yeniden onay istendi. |
| [`P03-RATE[stale]` · rate-1](rate-1.log) | Geçti | 0 | 4.854 | Eski yayın CHECKING kalır. Taze kur uyarısı ile makas yazımı 422 döner. | Eski kurla yazım reddedildi. %7 taslak korundu. |
| [`PANEL-MARKET[1366x768]` · market-1](market-1.log) | Geçti | 0 | 18.902 | Aynı TV ve vitrin satırları, şube seçimi, manuel giriş ve çevrimdışı süre sonu. | Manuel fiyat, süre sonu ve şubeye özel yayın doğrulandı. |
| [`PANEL-TV[1366x768]` · tv-1](tv-1.log) | Geçti | 0 | 30.9 | Stok, fotoğraf yayını, şube yalıtımı ve altın geçişleri | Üç fotoğraf, şube ayrımı, yayın kapatma ve salt okuma erişimi doğrulandı. |
| [`P03-SESSION` · session-1](session-1.log) | Geçti | 0 | 6.178 | Oturumsuz özel erişim, geçersiz geri dönüş ve yanlış JWT hedef kitlesi reddedilir. İki sekmede çıkış. | Oturum denetimi ve iki sekmede çıkış doğrulandı. |
| [`PANEL-ROLES[1366x768]` · roles-1](roles-1.log) | Geçti | 0 | 4.726 | İzole Chrome: tek İşletme Yöneticisi, mevcut modüllerde işlem ve son yönetici koruması. | Son yönetici koruması ve erişim denetimi çalıştı. |

## Teknik kontroller

| Test ve kanıt | Durum | Çıkış | Süre (sn) | Beklenen | Gözlenen |
|---|---|---:|---:|---|---|
| [`types` · types-1](types-1.log) | Geçti | 0 | 2.414 | Tür hatası olmaması | Tip hatası bulunmadı. |
| [`types` · types-2](types-2.log) | Geçti | 0 | 2.441 | Tür hatası olmaması | Tip hatası bulunmadı. |
| [`types` · types-3](types-3.log) | Geçti | 0 | 2.127 | Tür hatası olmaması | Tip hatası bulunmadı. |
| [`build` · build-1](build-1.log) | Geçti | 0 | 9.904 | Panel üretim derlemesi | Üretim derlemesi tamamlandı. |
| [`build` · build-2](build-2.log) | Geçti | 0 | 8.699 | Panel üretim derlemesi | Üretim derlemesi tamamlandı. |
| [`build` · build-3](build-3.log) | Geçti | 0 | 7.548 | Panel üretim derlemesi | Üretim derlemesi tamamlandı. |
| [`diff` · diff-1](diff-1.log) | Geçti | 0 | 0.025 | Değişen satırlarda boşluk hatası olmaması | Boşluk hatası bulunmadı. |
