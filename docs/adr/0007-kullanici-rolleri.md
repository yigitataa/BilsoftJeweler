# ADR-07 · İşletme yöneticisi ve kullanıcı rolleri

Bu kayıt 009’daki önceki davranışı belgeler. [Geçerli tek yönetici sözleşmesi](../verification/tek-yonetici.md)

İşletme yönetimi geçerli JWT’nin `sub` kimliğini ve veritabanındaki etkin İşletme Yöneticisi atamasını birlikte kullanır. Uygulama, mevcut tek OIDC issuer ve API audience sözleşmesini kullanır. Sağlayıcı değişirse mevcut `sub` hesapları yeniden eşlenmelidir. Yönetim uygulamasından gelen rol adı, e-posta veya işletme parametresi tek başına yetki sağlamaz.

| Rol | Kapsam | Mevcut izin eşlemesi |
| --- | --- | --- |
| İşletme Yöneticisi (`businessAdmin`) | Kendi işletmesinin tüm şubeleri ve kullanıcıları. Sonradan açılan şubeleri de kapsar. | `can_manage_price_rule`, `can_write_catalog`, `can_receive_stock`, `can_open_cash`, `can_write_cash_movement`, `can_close_cash`, `can_create_sale`, `can_return_sale`, `can_manage_accounts`, `can_manage_purchases`, `can_collect_receivables`, `can_buy_gold`, `can_exchange_gold`, `can_manage_gold`. |
| Satış ve Kasa (`SALES_CASH`) | Atandığı şube. | Kasa açma, hareket yazma ve kapatma. Satış ve iade. Müşteri tahsilatı. |
| Stok (`STOCK`) | Atandığı şube. | Ürün kartı ve tekil stok girişi. |
| Fiyat Yönetimi (`PRICING`) | Atandığı şube. | Makas, manuel fiyat ve kamu yayın seçimi. |
| Salt Okuma (`VIEWER`) | Atandığı şube. | Şube üyeliğiyle açılan mevcut okuma yolları. Sıfır yazma biti. |
| Önceki işlem izinleri (`LEGACY`) | Migration sırasında bulunan şube ataması. | Saklanan özgün yazma bitleri. Yeni davet veya rol düzenleme girişinde bu rol seçilemez. |

Şube rolleri aynı şube içinde birleşir. İşletme Yöneticisi işletme kapsamındadır. 009, mevcut `pricing.branch_membership` satırlarını ve izinlerini değiştirmeden taşır. Bit maskesi bir hazır rolle tam eşleştiğinde o rol kullanılır. Karma eski yetkiler `LEGACY` kaydında özgün maskeyle taşınır. Önceden tüm işlem izinlerini taşıyan üyeler de mevcut atamalarını korur. Bir eski kullanıcı yeni şube ve rollerle kaydedilirse bu açık atama önceki izinlerin yerini alır.

Rol ve üyelik projeksiyonu tek PostgreSQL işleminde güncellenir. Eski fiyat, stok, satış, kasa, cari ve altın RLS kuralları bu üyelik satırlarını okumaya devam eder. Erişim kaldırıldığında etkilenen işletmenin üyelikleri silinir. Açık JWT sonraki özel şube isteğinde 404 alır. Diğer işletmelerdeki üyelikler aynı işlemden etkilenmez. İşletme bazlı işlem kilidi rol değişikliklerini sıralar. Kilitten sonra aktör yetkisi yeniden okunur. Son etkin yöneticinin devre dışı bırakılması veya rolünün düşürülmesi 409 döner. Bekleyen yönetici daveti etkin yönetici sayılmaz.

Davet için normalize edilmiş e-posta, rol ataması ve yedi günlük tek kullanımlık bir kod oluşturulur. Depoda kodun SHA-256 özeti tutulur. Alıcı mevcut sağlayıcıdan giriş yapıp kodu uygulamada verir. JWT’deki e-posta ve gerçek boolean `email_verified=true` claim’i kodun hedefiyle eşleştiğinde davet doğrulanmış `sub` kimliğine bağlanır. Bağlama, üyelik ve denetim tek işlemdir. Aynı kod ikinci kez çalışmaz. Süresi dolan veya kaybolan kod, yetkili yöneticinin sürüm denetimli yenilemesiyle değiştirilir. [OpenID Connect claim sözleşmesi](https://openid.net/specs/openid-connect-core-1_0-errata2.html)

Kimlik sisteminde resmi SCIM 2.0 kullanıcı oluşturma yetkisi yapılandırılmışsa sunucu `POST /Users` çağrısı yapar. Yapılandırma eksikse veya yetki reddedilirse uygulama daveti kalır. 201 ve 409 aynı işleme durumu olarak sunulur. Dizin yanıtı uygulama üyeliğini veya e-posta doğrulamasını açmaz. Başka bir sağlayıcıya yönlendirme izlenmez. Gerçek sağlayıcı kabulü, sağlayıcı yapılandırması ve doğrulanmış API claim’leriyle ayrıca değerlendirilir. [SCIM 2.0 protokolü](https://www.rfc-editor.org/rfc/rfc7644.html#section-3.3)

Denetim kaydı davet, yenileme, bağlama, rol/şube değişikliği, erişim kaldırma ve ilk atamada aktör, işletme, hedef hesap, önceki/yeni durum ve DB saatini saklar. Kod ve özet yönetim listesine veya denetim içeriğine çıkmaz. Uygulama veritabanı rolünün yönetim tablolarına doğrudan okuma veya yazma izni yoktur. Atamalar sınırlı işlevlerden geçer. İlk yönetici ataması şema sahibine ayrıdır.

[09A işlev ve kabul kaydı](../verification/panel-09a.md)
