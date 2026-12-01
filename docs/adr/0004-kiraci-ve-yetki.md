# ADR-04 · Kiracı ve yetki

**Karar.** Kiracı ve şube bağlamı doğrulanmış üyelikten sunucuda çözülür. Sunucu her yönetim yazımında şube yetkisini denetler. PostgreSQL RLS, işlem ömrüyle sınırlı bağlam kullanır. Uygulama rolü tablo sahibi veya RLS atlama yetkili rol olamaz. Kamu slug'ı sunucuda şubeye çözülür. Kamu yanıtı yayındaki fiyat alanlarıyla sınırlanır.

**Uygulama.** ASP.NET Core, yapılandırılan HTTPS kimlik sağlayıcısının JWT erişim belirtecini doğrular. Doğrulanan `sub` ile şube üyeliği ve yazım yetkisi PostgreSQL'den çözülür. `PUT /api/v1/admin/branches/{branchId}/price-rule` beklenen kural sürümünü alır. Sürüm çakışması HTTP 409 döner. Kural, yeni yayın ve denetim kaydı tek işlemde yazılır. Makas değişikliği için taze kur bulunmuyorsa istek HTTP 422 ile reddedilir. Gerçek sağlayıcıyla oturum kabulü [doğrulama kaydında](../verification/authorization/README.md#gerçek-oturum-kabulü) takip edilir.

**Risk ve geri dönüş.** Bağlantı havuzunda kalan bağlam kiracılar arası sızıntı yaratabilir. Bağlamsız özel erişim kapalıdır. İzolasyon bozulursa özel erişim kapatılır ve önceki doğrulanmış yetki politikasına dönülür.

**Testler.** İki işletmeli A/B fixture ile AUTH-01–04 ve gerçek PostgreSQL uygulama rolü. Yazım ve bütünlük için API-03–04 ve DB-03–05.
