# ADR-01 · Uygulama sınırı

**Karar.** Tek ASP.NET Core 10 modüler monolit ve tek Next.js/TypeScript web uygulaması aynı depoda yer alır. PostgreSQL kalıcı veriyi taşır. İlk fiyat akışının giriş noktası REST'tir ve TV ile vitrin aynı fiyat sözleşmesini kullanır.

**Uygulama.** İskelet API süreci için `GET /health/live` ve web için `GET /` sağlar. Migration adımı, DB hazırlık kontrolünü ayrı bir uç olarak ekler. İlk fiyat demosunda ekranlar beş saniyelik REST sorgulamasıyla güncellenir. SignalR, yayın yükü ve gecikmesi ölçüldüğünde değerlendirilir.

**Risk ve geri dönüş.** Süreç canlıyken DB erişimi kesilebilir. Dağıtım geri alınırken API ile web birlikte önceki uyumlu sürüme döner; geçişlerde REST sözleşmesi sürümlenir.

**Testler.** S-01, S-02, DB-01, WEB-01 ve WEB-02.
