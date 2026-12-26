export const sourceTime = new Intl.DateTimeFormat("tr-TR", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "Europe/Istanbul",
});

export const freshnessLabels = {
  FRESH: "Güncel",
  STALE: "Sistem güncellemesi gecikti",
  WAITING: "Sağlayıcıdan güncel fiyat bekleniyor",
  CHECKING: "Veri bağlantısı kontrol ediliyor",
  UNAVAILABLE: "Fiyat verisi yok",
};
