# ADR-02 · Fiyat sözleşmesi

**Karar.** İlk sembol `XAU_FINE_GRAM`, birim `TRY_PER_FINE_GRAM`, yön `SELL` ve başlangıç makası `0.01` oranıdır. Hesap `decimal` ile yapılır. Ham kuru `1 + makas` ile çarptıktan sonra tutar 5 TL'nin en yakın üst katına yuvarlanır. Tam kat aynı kalır. 5000 TL has gram kuru `"5050.00"` sonucunu verir. API tutarları noktalı, iki basamaklı ondalık metin olarak taşır.

**Uygulama.** İlk dikey dilimde `GET /api/v1/public/stores/{slug}/prices` sembol, tutar, birim, yön, durum, yayın sürümü ve zaman alanlarını sunar. Sıfır veya negatif ham kur ve uyumsuz birim geçerli fiyat üretemez. Makasın kabul aralığı bu iskelette tanımlanmamıştır. Kural değiştiğinde aynı snapshot için de şube ve sembol kapsamında yayın sürümü artar. İlk demo için iki ekranda görünme hedefi 10 saniyedir.

**Risk ve geri dönüş.** Birim ya da işlem sırası değişikliği yanlış fiyat yayabilir. Hesap kuralı sürümlenir ve geçmiş sürümden yeniden hesaplanır; geri alınan kural yeni bir yayın sürümüyle etkinleşir.

**Testler.** U-01–04, API-01, API-03, DB-03 ve WEB-02.
