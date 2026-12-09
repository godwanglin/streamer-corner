import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { HandCoins, Image as ImageIcon, Monitor, Plus, X } from "lucide-react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api.js";
import AssetLibrary from "../overlay/AssetLibrary.jsx";
import { CANVAS, TypeIcon, templateItems } from "../overlay/widgets.jsx";
import { FittedDonation } from "../overlay/DonationCard.jsx";
import { TEMPLATES, newStyleId, normalizeStyle } from "../overlay/donationStyle.js";
import { Button } from "../components/Button.jsx";
import { toast } from "../components/Toast.jsx";

const SAMPLE = { name: "budi.gaming", amount: 50000, message: "Semangat streamingnya!" };

function StyleThumb({ style }) {
  return (
    <div className="ds-thumb">
      <FittedDonation width={260} height={120} mode={style.text} ev={SAMPLE} />
    </div>
  );
}

// "Buat gaya": every template, drawn with its own look.
function TemplatePicker({ onPick, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tpl-modal" role="dialog" aria-modal="true" aria-labelledby="tpl-title">
        <div className="modal-head">
          <h2 id="tpl-title">Pilih template gaya donasi</h2>
          <button type="button" className="icon-plain" aria-label="Tutup" onClick={onClose}><X size={16} /></button>
        </div>
        <p className="tpl-lead">Pilih yang paling mirip dengan keinginanmu. Semua bagiannya bisa diubah lagi: ukuran, warna, font, dan tampilan saat ada media share.</p>
        <div className="tpl-grid">
          {TEMPLATES.map((t) => (
            <button key={t.id} type="button" className="tpl-card" onClick={() => onPick(t.id)}>
              <StyleThumb style={t.style} />
              <strong>{t.name}</strong>
              <em>{t.desc}</em>
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function DonationStyles() {
  const [list, setList] = useState(null);
  const [picking, setPicking] = useState(false);
  const [msg, setMsg] = useState({ text: "", ok: true });
  const navigate = useNavigate();

  useEffect(() => {
    api("/api/streamer/donation-styles").then((r) => setList(r?.items ?? [])).catch((e) => setMsg({ text: e.message, ok: false }));
  }, []);

  const saveList = async (items, done) => {
    try {
      const r = await api("/api/streamer/donation-styles", { method: "PUT", body: { items } });
      setList(r.items);
      setMsg({ text: done, ok: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    }
  };
  const duplicate = (s) => saveList([...list, { ...s, id: newStyleId(), name: `${s.name} (salinan)`.slice(0, 40) }], `"${s.name}" diduplikat.`);
  const makeDefault = (s) => saveList([s, ...list.filter((x) => x.id !== s.id)], `"${s.name}" sekarang jadi gaya utama.`);
  const remove = (s) => {
    if (!window.confirm(`Hapus gaya "${s.name}"? Widget Donasi yang memakainya pindah ke gaya utama.`)) return;
    saveList(list.filter((x) => x.id !== s.id), `"${s.name}" dihapus.`);
  };
  const full = (list?.length ?? 0) >= 20;

  return (
    <section className="panel">
      <h2><HandCoins size={18} aria-hidden /> Gaya donasi <span className="count">{list?.length ?? 0}</span></h2>
      <div className="panel-head">
        <p className="ds-intro">Atur tampilan notifikasi donasi Saweria dan Sociabuzz: ukuran, warna, font, dan gaya kartu. Tampilan untuk donasi teks biasa dan donasi dengan media share diatur terpisah.</p>
        <Button variant="success" disabled={full} onClick={() => setPicking(true)}><Plus size={16} aria-hidden /> Buat gaya</Button>
      </div>
      {list && list.length === 0 && (
        <div className="empty-state">
          <div className="empty-icon" aria-hidden><HandCoins size={34} /></div>
          <b>Belum ada gaya sendiri</b>
          <span className="dim">Widget Donasi sekarang memakai “Klasik Hijau”. Klik “Buat gaya” dan pilih template untuk mulai mengubahnya.</span>
        </div>
      )}
      <div className="ov-list">
        {list?.map((raw, i) => {
          const s = normalizeStyle(raw);
          return (
            <div key={s.id} className="ov-card">
              <Link to={`/streamers/overlays/donation-styles/${s.id}`} className="ov-card-thumb ds-card-thumb"><StyleThumb style={s} /></Link>
              <div className="ov-card-body">
                <b>{s.name} {i === 0 && <span className="ds-main-tag">Utama</span>}</b>
                <span className="dim">{i === 0 ? "Dipakai widget Donasi yang belum memilih gaya" : "Pilih di widget Donasi pada editor overlay"}</span>
                <div className="row">
                  <Button size="sm" onClick={() => navigate(`/streamers/overlays/donation-styles/${s.id}`)}>Edit</Button>
                  {i > 0 && <Button variant="secondary" size="sm" onClick={() => makeDefault(s)}>Jadikan utama</Button>}
                  <Button variant="secondary" size="sm" disabled={full} onClick={() => duplicate(s)}>Duplikat</Button>
                  <Button variant="danger" size="sm" iconOnly aria-label={`Hapus ${s.name}`} title="Hapus" onClick={() => remove(s)}><X size={16} /></Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {full && <p className="hint">Maksimal 20 gaya. Hapus yang tidak dipakai untuk membuat yang baru.</p>}
      {msg.text && <p className={msg.ok ? "ok-text" : "note"}>{msg.text}</p>}
      {picking && <TemplatePicker onClose={() => setPicking(false)} onPick={(id) => navigate(`/streamers/overlays/donation-styles/new?template=${id}`)} />}
    </section>
  );
}

export const overlayUrl = (token, item) => `${window.location.origin}/overlay/${token}${item ? `?item=${item}` : ""}`;

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    window.prompt("Salin link ini:", text);
    return false;
  }
}

// A small picture of the layout: one coloured box per item.
function Thumb({ overlay }) {
  const c = CANVAS[overlay.aspect];
  return (
    <div className={"ov-thumb " + (overlay.aspect === "9:16" ? "tall" : "wide")}>
      {(overlay.items || []).filter((i) => !i.hidden).map((i) => (
        <span key={i.id} className={"thumb-box " + i.type}
          style={{ left: `${(i.x / c.w) * 100}%`, top: `${(i.y / c.h) * 100}%`, width: `${(i.w / c.w) * 100}%`, height: `${(i.h / c.h) * 100}%` }}>
          <TypeIcon type={i.type} size={14} />
        </span>
      ))}
    </div>
  );
}

function OverlayList() {
  const [list, setList] = useState(null);
  const [draft, setDraft] = useState(null); // { name, aspect, template }
  const [msg, setMsg] = useState({ text: "", ok: true });
  const navigate = useNavigate();

  const load = () => api("/api/streamer/overlays").then((r) => setList(r?.items ?? [])).catch((e) => setMsg({ text: e.message, ok: false }));
  useEffect(() => {
    load();
  }, []);

  const create = async () => {
    try {
      const o = await api("/api/streamer/overlays", {
        method: "POST",
        body: { name: draft.name.trim() || "Overlay", aspect: draft.aspect, items: templateItems(draft.aspect, draft.template) },
      });
      navigate(`/streamers/overlays/${o.id}`);
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    }
  };

  const duplicate = async (o) => {
    try {
      await api("/api/streamer/overlays", { method: "POST", body: { name: `${o.name} (salinan)`.slice(0, 40), aspect: o.aspect, items: o.items } });
      setMsg({ text: `"${o.name}" diduplikat.`, ok: true });
      load();
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    }
  };

  const remove = async (o) => {
    if (!window.confirm(`Hapus overlay "${o.name}"? Link-nya langsung berhenti bekerja.`)) return;
    try {
      await api(`/api/streamer/overlays/${o.id}`, { method: "DELETE" });
      load();
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    }
  };

  const copy = async (o) => {
    if (await copyText(overlayUrl(o.token))) toast(`Link “${o.name}” disalin. Tempel di TikTok LIVE Studio atau OBS sebagai sumber link.`, { ms: 4200 });
  };

  return (
      <section className="panel">
        <div className="panel-head">
          <h2><Monitor size={18} aria-hidden /> Overlay saya <span className="count">{list?.length ?? 0}</span></h2>
          {!draft && (
            <Button variant="success" onClick={() => setDraft({ name: "", aspect: "16:9", template: "starter" })}>
              <Plus size={16} aria-hidden /> Buat overlay
            </Button>
          )}
        </div>

        {draft && (
          <div className="composer ov-composer">
            <label>
              Nama
              <input autoFocus maxLength={40} placeholder="Misal: Overlay utama" value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })} onKeyDown={(e) => e.key === "Enter" && create()} />
            </label>
            <div className="composer-field">
              <span className="field-label">Ukuran</span>
              <div className="segmented">
                {[["16:9", "16:9 · PC / landscape"], ["9:16", "9:16 · HP / portrait"]].map(([v, l]) => (
                  <button key={v} type="button" className={draft.aspect === v ? "on" : ""} onClick={() => setDraft({ ...draft, aspect: v })}>{l}</button>
                ))}
              </div>
            </div>
            <div className="composer-field">
              <span className="field-label">Template</span>
              <div className="segmented">
                {[["starter", "Siap pakai"], ["empty", "Kosong"]].map(([v, l]) => (
                  <button key={v} type="button" className={draft.template === v ? "on" : ""} onClick={() => setDraft({ ...draft, template: v })}>{l}</button>
                ))}
              </div>
            </div>
            <div className="composer-actions">
              <Button onClick={create}>Buat</Button>
              <Button variant="secondary" onClick={() => setDraft(null)}>Batal</Button>
            </div>
          </div>
        )}

        {list && list.length === 0 && !draft && (
          <div className="empty-state">
            <div className="empty-icon" aria-hidden><Monitor size={34} /></div>
            <b>Belum ada overlay</b>
            <span className="dim">Klik “Buat overlay”, pilih 16:9 atau 9:16, lalu atur posisi itemnya.</span>
          </div>
        )}

        <div className="ov-list">
          {list?.map((o) => (
            <div key={o.id} className="ov-card">
              <Link to={`/streamers/overlays/${o.id}`} className="ov-card-thumb"><Thumb overlay={o} /></Link>
              <div className="ov-card-body">
                <b>{o.name}</b>
                <span className="dim">{o.aspect} · {CANVAS[o.aspect].w}×{CANVAS[o.aspect].h} · {(o.items || []).length} item</span>
                <div className="row">
                  <Button size="sm" onClick={() => navigate(`/streamers/overlays/${o.id}`)}>Edit</Button>
                  <Button variant="secondary" size="sm" onClick={() => copy(o)}>Salin link</Button>
                  <Button variant="secondary" size="sm" onClick={() => window.open(`${overlayUrl(o.token)}?preview=true`, `bv-preview-${o.id}`)}>Preview</Button>
                  <Button variant="secondary" size="sm" onClick={() => duplicate(o)}>Duplikat</Button>
                  <Button variant="danger" size="sm" iconOnly aria-label={`Hapus ${o.name}`} title="Hapus" onClick={() => remove(o)}><X size={16} /></Button>
                </div>
              </div>
            </div>
          ))}
        </div>
        {msg.text && <p className={msg.ok ? "ok-text" : "note"}>{msg.text}</p>}
      </section>
  );
}

const TABS = [
  { id: "overlay", label: "Overlay", icon: Monitor },
  { id: "donasi", label: "Gaya Donasi", icon: HandCoins },
  { id: "gambar", label: "Gambar", icon: ImageIcon },
];

export default function Overlays() {
  // The tab lives in the URL (?tab=…), so coming back from an editor opens the same tab.
  const [params, setParams] = useSearchParams();
  // TTS and music moved to their own pages in the sidebar: old links still land there
  if (params.get("tab") === "tts") return <Navigate to="/streamers/tts" replace />;
  if (params.get("tab") === "musik") return <Navigate to="/streamers/music" replace />;
  const tab = TABS.some((t) => t.id === params.get("tab")) ? params.get("tab") : "overlay";
  const pick = (id) => setParams(id === "overlay" ? {} : { tab: id }, { replace: true });

  return (
    <>
      <header>
        <h1>Overlay</h1>
        <p>Tampilan di layar live (TikTok LIVE Studio atau OBS): notifikasi gift dan donasi, feed, gambar, dan teks. Pasang satu link untuk semua item, atau link per item.</p>
      </header>

      <div className="page-tabs" role="tablist" aria-label="Bagian overlay">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
            className={tab === t.id ? "on" : ""} onClick={() => pick(t.id)}>
            <t.icon size={17} aria-hidden />{t.label}
          </button>
        ))}
      </div>

      <div className="tab-body" key={tab} role="tabpanel">
        {tab === "overlay" && <OverlayList />}
        {tab === "donasi" && <DonationStyles />}
        {tab === "gambar" && (
          <section className="panel">
            <h2><ImageIcon size={18} aria-hidden /> Gambar saya</h2>
            <AssetLibrary />
          </section>
        )}
      </div>
    </>
  );
}
