# ADR-05 · Test ve yayın

**Karar.** Bir değişiklik, ilgili katalog kimlikleri ve ham kanıtıyla doğrulanır. İskelet için temiz kurulum ve iki HTTP giriş noktası S-01 kapsamındadır. Çalışma kuralları ve sonuç durumları `AGENTS.md` dosyasındadır.

**Uygulama.** Daha sonraki yayın adımında CI, test başarısızlığında işi başarısız sayar ve üretilmiş raporu yükler. İlk yerel demo yapay kur verisi kullanır. Gerçek veri kullanımı ve yeniden dağıtım lisansı ile ürünün yayın kararı ayrı kaydedilir.

**Risk ve geri dönüş.** Eksik kanıt ya da onaysız veriyle yayın, doğrulama ve lisans sorunları doğurur. Bir yayın sorunu oluşursa son kanıtlanmış sürüme dönülür. Veri erişimi geri çekilirse gerçek sağlayıcı yayından çıkarılır.

**Testler.** S-01, S-03 ve S-04.
