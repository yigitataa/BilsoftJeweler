# ADR-03 · Kur yaşı

**Karar.** Kur yaşı UTC kaynak zamanı `observedAt` üzerinden hesaplanır. `receivedAt` teslim zamanıdır. Geçerli snapshot 90 saniyeden gençken `FRESH`, tam 90 saniyede ve sonrasında `STALE` olur. Güvenilir snapshot yoksa `UNAVAILABLE` döner ve tutar boştur. Son geçerli tutar bayatlık durumuyla birlikte sunulabilir.

**Uygulama.** Sırası bozuk teslim ve izin verilen saat sapmasını aşan kur, geçerli snapshot'ı ezmez. Muadil kaynak aynı birim, yön ve güncellik kurallarıyla ayrıca doğrulanır. Saat sapması toleransı sağlayıcı entegrasyonu adımında belirlenir. Ekranlar `freshUntil - serverTime` ile kalan süreyi hesaplar ve yeniden bağlantıda durumu tekrar okur. Önbellek eklenirse kaynak zamanı ve yayın sürümü korunur; önbelleğe yazmak kur yaşını sıfırlamaz.

**Risk ve geri dönüş.** Gecikmiş teslim veya hatalı saat bayat kuru canlı gösterebilir. Sorunlu kaynak askıya alınır. Uygun muadil yoksa son doğrulanmış kurun gerçek durumu gösterilir.

**Testler.** U-05–08, API-02, WEB-03 ve WEB-04.
