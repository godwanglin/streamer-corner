import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { api, upload } from "../api.js";
import { Button } from "../components/Button.jsx";

const mb = (n) => (n / (1024 * 1024)).toLocaleString("id-ID", { maximumFractionDigits: 1 });

// The streamer's uploaded images. With onPick it works as a picker (editor), without it
// as a manager (Overlays page).
export default function AssetLibrary({ onPick, selected }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState({ text: "", ok: true });
  const input = useRef(null);

  const load = () => api("/api/streamer/assets").then(setData).catch((e) => setMsg({ text: e.message, ok: false }));
  useEffect(() => {
    load();
  }, []);

  const onFiles = async (files) => {
    if (!files?.length) return;
    setBusy(true);
    setMsg({ text: "", ok: true });
    let last = null;
    try {
      for (const f of files) {
        if (data && f.size > data.maxFile) throw new Error(`${f.name}: maksimal 5 MB`);
        last = await upload("/api/streamer/assets", f);
      }
      setMsg({ text: files.length > 1 ? `${files.length} gambar terupload.` : "Gambar terupload.", ok: true });
      if (onPick && last) onPick(last.id);
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
      load();
    }
  };

  const remove = async (a) => {
    if (!window.confirm(`Hapus gambar "${a.name}"? Overlay yang memakainya jadi kosong.`)) return;
    try {
      await api(`/api/streamer/assets/${a.id}`, { method: "DELETE" });
      load();
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    }
  };

  const pct = data ? Math.min(100, (data.used / data.maxBytes) * 100) : 0;
  return (
    <div className="assets">
      <div className="assets-head">
        <Button variant="success" disabled={busy} onClick={() => input.current?.click()}>
          <Plus size={16} aria-hidden /> {busy ? "Mengupload…" : "Upload gambar"}
        </Button>
        <input ref={input} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden
          onChange={(e) => onFiles([...e.target.files])} />
        {data && (
          <div className="usage" title={`${data.count}/${data.maxCount} file`}>
            <div className="usage-bar"><i style={{ width: pct + "%" }} /></div>
            <span className="dim">{mb(data.used)} / {mb(data.maxBytes)} MB · {data.count}/{data.maxCount} file</span>
          </div>
        )}
      </div>
      <p className="hint">PNG, JPG, GIF, atau WebP, maksimal 5 MB per file. PNG/WebP transparan cocok untuk frame.</p>
      {msg.text && <p className={msg.ok ? "ok-text" : "note"}>{msg.text}</p>}
      {data && data.items.length === 0 && <div className="empty-state"><b>Belum ada gambar</b><span className="dim">Upload logo, frame, atau stiker kamu.</span></div>}
      <div className="asset-grid">
        {data?.items.map((a) => (
          <div key={a.id} className={"asset" + (selected === a.id ? " selected" : "")}>
            <button type="button" className="asset-thumb" title={a.name} onClick={() => onPick?.(a.id)} disabled={!onPick}>
              <img src={`/api/overlay-assets/${a.id}`} alt={a.name} loading="lazy" />
            </button>
            <div className="asset-meta">
              <span className="asset-name">{a.name}</span>
              <Button variant="danger" size="sm" iconOnly aria-label={`Hapus ${a.name}`} title="Hapus" onClick={() => remove(a)}><X size={16} /></Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
