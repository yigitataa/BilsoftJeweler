# ADR-03 · Kur yaşı

**Karar.** Kur yaşı UTC kaynak zamanı `observedAt` üzerinden hesaplanır. `receivedAt` teslim zamanıdır. Geçerli snapshot 90 saniyeden gençken `FRESH`, tam 90 saniyede ve sonrasında `STALE` olur. Güvenilir snapshot yoksa `UNAVAILABLE` döner ve tutar boştur. Son geçerli tutar bayatlık durumuyla birlikte sunulabilir.

**Uygulama.** Sırası bozuk teslim geçerli snapshot'ı ezmez. GoldAPI.io `XAU/TRY` yanıtından gram tutarı ve Unix kaynak zamanı alınır. Gelecekteki kaynak zamanı reddedilir ve kur yaşı API'nin alma zamanıyla sıfırlanmaz. Muadil kaynak aynı birim, yön ve güncellik kurallarıyla ayrıca doğrulanır. Ekranlar `freshUntil - serverTime` ile kalan süreyi hesaplar ve yeniden bağlantıda durumu tekrar okur. Önbellek eklenirse kaynak zamanı ve yayın sürümü korunur.

**Risk ve geri dönüş.** Gecikmiş teslim veya hatalı saat bayat kuru canlı gösterebilir. Sorunlu kaynak askıya alınır. Uygun muadil yoksa son doğrulanmış kurun gerçek durumu gösterilir.

**Testler.** U-05–08, API-02, WEB-03, WEB-04 ve WEB-GOLD.
