import { usePrivateDraft } from "../panel-drafts";
import { PanelNotice } from "../panel-notice";
import { useEffect, useRef, useState } from "react";
import { decimalText } from "../decimal-text";
import { usePanelBranch } from "../panel-session";
import panel from "../panel.module.css";
import styles from "./stock.module.css";

type Settings = { enabled: boolean; revision: string; photos: string[] };
type Product = { id: string; name: string; salePriceTry: string };

// Yeniden kodlama dosya adını, konum ve kamera bilgilerini yayına taşımaz.
async function photoData(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 15 * 1024 ** 2)
    throw new Error("En fazla 15 MB boyutunda JPEG, PNG veya WebP seçin.");
  const image = await createImageBitmap(file);
  try {
    const ratio = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * ratio));
    canvas.height = Math.max(1, Math.round(image.height * ratio));
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [.9, .8, .68, .5]) {
      const data = canvas.toDataURL("image/jpeg", quality).split(",")[1];
      if (data.length <= 1333332) return data;
    }
    throw new Error("Fotoğraf çok büyük. Daha küçük bir dosya seçin.");
  } finally {
    image.close();
  }
}

export function TvEditor({ product, count, onClose }: {
  product: Product; count: number; onClose: (enabled?: boolean) => void;
}) {
  const { branch, expire } = usePanelBranch();
  const url = `/api/panel/branches/${branch.id}/inventory/tv/${product.id}`;
  const dialog = useRef<HTMLDialogElement>(null);
  const [loaded, setLoaded] = useState<Settings>();
  const [edit, setSettings] = usePrivateDraft<Settings>(`tv.${product.id}`);
  const settings = loaded && (edit?.revision === loaded.revision ? edit : loaded);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const controller = new AbortController();
    fetch(url, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (response.status === 401) return expire();
      if (!response.ok) throw new Error();
      setLoaded(await response.json());
    }).catch(() => {
      if (!controller.signal.aborted) setError("Yayın bilgileri alınamadı. Pencereyi kapatıp yeniden açın.");
    });
    return () => { controller.abort(); element.close(); };
  }, [url, expire]);

  async function upload(files: File[], index: number) {
    if (!settings || !files.length) return;
    setError("");
    if (files.length + index > 3) return setError("Bir ürün için en fazla üç fotoğraf seçebilirsiniz.");
    setBusy(true);
    try {
      const photos = [...settings.photos];
      for (const file of files) photos[index++] = await photoData(file);
      setSettings({ ...settings, photos });
    } catch (e) {
      setError(e instanceof Error && !(e instanceof DOMException) ? e.message : "Fotoğraf açılamadı.");
    } finally { setBusy(false); }
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings), signal: AbortSignal.timeout(15000) });
      if (response.status === 401) return expire();
      if (response.status === 409) return setError("Kart değişti. Pencereyi yeniden açıp güncel kaydı kontrol edin.");
      if (!response.ok) throw new Error();
      setSettings(undefined);
      onClose(settings?.enabled);
    } catch { setError("Yayın kaydedilemedi. Bağlantınızı ve katalog yetkinizi kontrol edin."); }
    finally { setBusy(false); }
  }

  return (
    <dialog ref={dialog} className={`${panel.dialogTheme} ${styles.labelDialog} ${styles.tvEditor}`}
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} aria-labelledby="tv-title">
      <h2 id="tv-title">TV yayını · {product.name}</h2>
      <p>{decimalText(product.salePriceTry, "TL")} · {count} adet · Fiyat stok kartından alınır.</p>
      {settings ? <>
        <label><input type="checkbox" checked={settings.enabled} disabled={busy}
          onChange={e => setSettings({ ...settings, enabled: e.target.checked })} /> TV’de göster</label>
        {!count && <p>Satılabilir stok geldiğinde seçili ürün otomatik olarak yayına girer.</p>}
        <p>Bir ila üç fotoğraf ekleyin. Görseller eklediğiniz sırayla üçer saniye gösterilir.</p>
        <div className={styles.photos}>
          {settings.photos.map((data, i) => (
            <div key={i}>
              <img src={"data:image/jpeg;base64," + data} alt={`Ürün açısı ${i + 1}`} />
              <button type="button" disabled={busy} className={panel.secondaryButton}
                onClick={() => setSettings({ ...settings, photos: settings.photos.filter((_, n) => n !== i) })}>
                {i + 1}. fotoğrafı kaldır
              </button>
            </div>
          ))}
        </div>
        {settings.photos.length < 3 && <label>Fotoğraf ekle
          <input type="file" multiple disabled={busy} accept="image/jpeg,image/png,image/webp" onChange={event => {
            void upload(Array.from(event.target.files ?? []), settings.photos.length);
            event.target.value = "";
          }} />
        </label>}
      </> : !error && <p>Yayın yükleniyor…</p>}
      {error && <PanelNotice guidance="Ürün kartındaki fotoğrafı ve TV yayın seçimini kontrol edin."
        role="alert">{error}</PanelNotice>}
      <footer>
        <button type="button" className={panel.secondaryButton} disabled={busy} onClick={() => onClose()}>Vazgeç</button>
        <button type="button" className={panel.primaryButton} disabled={busy || !settings?.photos.length} onClick={save}>
          {busy ? "İşleniyor…" : "Yayını kaydet"}
        </button>
      </footer>
    </dialog>
  );
}
