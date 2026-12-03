# Kalıcı çalışma kuralları

- Göreve `git rev-parse --show-toplevel` ile başla. Proje depo sınırı içinde çalış. Üst dizindeki depoya dosya ekleme veya commit atma.
- Her görevde bir test tamamlandığında kimliğini, durumunu, beklenen ve gözlenen sonucunu ve koşu kaydını bildir. Son koşu kaydına tam komutu, gerçek koşu çıkış kodunu, ortamı, commit kimliğini veya değişiklik kümesini, süreyi ve kanıt dosyasının yolunu veya CI koşu bağlantısını yaz. Çalıştırma yoksa çıkış koduna ve süreye uygulanamaz yaz.
- Durumlar `Geçti`, `Kaldı`, `Bloke`, `Çalıştırılmadı` ve `Atlandı`. Geçti, beklentinin çalıştırılarak doğrulandığını belirtir. Kaldı, gözlemin beklentiye uymadığını belirtir. Bloke, eksik önkoşulu veya erişimi belirtir. Çalıştırılmadı, koşusu olmayan kontrolü; Atlandı, gerekçesiyle kapsam dışı bırakılan kontrolü belirtir.
- Parametreli örnekleri kendi değerleriyle kaydet (ör. `U-05[89s]` ve `U-05[90s]`). Her tekrar denemesine ayrı kayıt ve kanıt yolu ver. Son durumla birlikte önceki denemeleri koru.
- Görev kapanışında her yeni işlevin girdisini, çıktısını, hata davranışını ve ilgili testi dosya referanslarıyla anlat. Gerçek kimlik bilgilerini, bağlantı sırlarını ve sağlayıcı anahtarlarını örneklere, fixture'lara veya kanıtlara alma.
