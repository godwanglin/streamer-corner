import { createPortal } from "react-dom";
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, BringToFront, Clapperboard, ClipboardPaste, CloudAlert, CloudCheck, Copy, CopyPlus, Crosshair, MessageCircle, Music2, Settings2, Eye, EyeOff, Gift, HandCoins, Link2, LoaderCircle, Lock, LockOpen, Magnet, MoveHorizontal, MoveVertical, PencilLine, Plus, SendToBack, Trash2, X } from "lucide-react";
import { api } from "../api.js";
import ContextMenu from "../components/ContextMenu.jsx";
import FloatingPanel, { Taskbar } from "../components/FloatingPanel.jsx";
import MusicPanel from "./MusicPanel.jsx";
import CommentTtsPanel from "./CommentTtsPanel.jsx";
import AssetLibrary from "../overlay/AssetLibrary.jsx";
import { CANVAS, GiftListContext, TypeIcon, WIDGETS, Widget, createBus, makeItem, newItemId, useGiftCatalog } from "../overlay/widgets.jsx";
import { useOverlayEvents } from "../overlay/useOverlayEvents.js";
import { DonationStylesContext } from "../overlay/donationStyle.js";
import { MediaTestDialog, sendTestDonation, sendTestGift, ttsNote } from "../overlay/testTools.jsx";
import { DonationStyles, copyText, overlayUrl } from "./Overlays.jsx";
import { Button } from "../components/Button.jsx";
import { toast } from "../components/Toast.jsx";

const Interactions = lazy(() => import("./Interactions.jsx"));

// The settings a widget depends on (songs, comment voice, donation styles, gifts) open right here
// in a floating window, so the editor is never left for them.
const SIDE_PANELS = {
  musik: { title: "Request lagu", icon: Music2, width: 680, render: () => <MusicPanel /> },
  tts: { title: "Bacakan komentar", icon: MessageCircle, width: 640, render: () => <CommentTtsPanel /> },
  donasi: { title: "Gaya donasi", icon: HandCoins, width: 760, render: () => <DonationStyles /> },
  gift: { title: "Interaksi gift", icon: Gift, width: 820, render: () => <Interactions /> },
};
const OpenPanel = createContext(() => {});
// which floating window holds the deeper settings of each widget type (right-click menu)
const TYPE_PANEL = { music: "musik", comments: "tts", donate: "donasi", gifts: "gift", alert: "gift", feed: "gift" };

function PanelLink({ to, children }) {
  const open = useContext(OpenPanel);
  return <Button variant="link" className="ds-link" onClick={() => open(to)}>{children} <ArrowRight size={15} aria-hidden /></Button>;
}

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const GRID = 10;

const keyOf = (name, aspect, items) => JSON.stringify([name, aspect, items]);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function NumberField({ label, value, onChange, min, max, step = 1, suffix }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (Number.isFinite(n)) onChange(clamp(Math.round(n / step) * step, min, max));
    else setText(String(value));
  };
  return (
    <label className="num-field">
      <span>{label}</span>
      <span className="num-wrap">
        <input inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        {suffix && <em>{suffix}</em>}
      </span>
    </label>
  );
}

const clock = (d) => d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });

// Autosave status in the header, the way Google Sheets shows it next to the title.
function SaveStatus({ state, dirty, onRetry }) {
  if (state.status === "error") {
    return (
      <span className="autosave err" title={state.error}>
        <CloudAlert size={16} aria-hidden /> Gagal menyimpan
        <Button size="sm" onClick={onRetry}>Coba lagi</Button>
      </span>
    );
  }
  if (state.status === "saving" || dirty) {
    return <span className="autosave busy"><LoaderCircle size={16} className="spin" aria-hidden /> Menyimpan…</span>;
  }
  return (
    <span className="autosave ok" title="Setiap perubahan tersimpan otomatis">
      <CloudCheck size={16} aria-hidden /> {state.at ? `Tersimpan ${clock(state.at)}` : "Semua perubahan tersimpan"}
    </span>
  );
}

// The name of a source, edited in place: Enter or clicking away saves, Esc cancels.
function LayerRename({ name, onDone }) {
  const [v, setV] = useState(name);
  const done = useRef(false);
  const finish = (value) => {
    if (done.current) return;
    done.current = true;
    const t = value === null ? null : value.trim().slice(0, 40);
    onDone(t ? t : null); // an empty name keeps the old one
  };
  return (
    <input className="layer-rename" value={v} maxLength={40} autoFocus aria-label="Nama sumber"
      onFocus={(e) => e.target.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(v);
        else if (e.key === "Escape") finish(null);
      }}
      onBlur={() => finish(v)} />
  );
}

function Toggle({ label, checked, onChange }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

// The "Tambah sumber" popup: every widget type the overlay page can draw.
function SourcePicker({ count, onAdd, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const full = count >= 40;
  return createPortal(
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal source-modal" role="dialog" aria-modal="true" aria-labelledby="src-title">
        <header className="modal-head">
          <h2 id="src-title">Tambah sumber</h2>
          <button type="button" className="icon-plain" onClick={onClose} aria-label="Tutup"><X size={18} /></button>
        </header>
        <div className="source-list">
          {Object.entries(WIDGETS).map(([type, w]) => (
            <button key={type} type="button" className="source-row" disabled={full} onClick={() => onAdd(type)}>
              <span className="source-ico"><w.Icon size={20} strokeWidth={2.1} /></span>
              <span className="source-text">
                <strong>{w.label}</strong>
                <em>{w.desc}</em>
              </span>
            </button>
          ))}
        </div>
        {full && <p className="hint">Maksimal 40 sumber per overlay. Hapus yang tidak dipakai dulu.</p>}
      </div>
    </div>,
    document.body,
  );
}

function Segmented({ value, options, onChange }) {
  return (
    <div className="segmented">
      {options.map(([v, l]) => (
        <button key={v} type="button" className={value === v ? "on" : ""} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

// Which saved donation style a Donasi widget uses; "" follows the main (first) style.
function DonationStylePick({ value, onChange }) {
  const styles = useContext(DonationStylesContext);
  const known = !value || styles.some((s) => s.id === value);
  return (
    <div className="field">
      <label>
        Gaya tampilan
        <select value={known ? value : ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">Gaya utama{styles[0] ? ` (${styles[0].name})` : " (Klasik Hijau)"}</option>
          {styles.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <PanelLink to="donasi">Atur gaya donasi</PanelLink>
    </div>
  );
}

// Settings that belong to one widget type.
function TypeProps({ item, setProps }) {
  const p = item.props;
  const [picking, setPicking] = useState(false);
  switch (item.type) {
    case "alert":
      return (
        <>
          <NumberField label="Tampil" suffix="detik" value={p.duration ?? 5} min={1} max={20} onChange={(v) => setProps({ duration: v })} />
          <Toggle label="Tampilkan efek di game" checked={p.showEffect} onChange={(v) => setProps({ showEffect: v })} />
          <Toggle label="Gabung gift beruntun (combo x10)" checked={p.combo} onChange={(v) => setProps({ combo: v })} />
        </>
      );
    case "feed":
      return (
        <>
          <NumberField label="Jumlah baris" value={p.max ?? 5} min={1} max={10} onChange={(v) => setProps({ max: v })} />
          <NumberField label="Hilang setelah" suffix="detik (0 = tetap)" value={p.fade ?? 30} min={0} max={600} onChange={(v) => setProps({ fade: v })} />
          <Toggle label="Tampilkan efek di game" checked={p.showEffect} onChange={(v) => setProps({ showEffect: v })} />
        </>
      );
    case "image":
      return (
        <>
          <div className="field">
            <span className="field-label">Gambar</span>
            <Button size="sm" onClick={() => setPicking(!picking)}>{picking ? "Tutup" : p.assetId ? "Ganti gambar" : "Pilih gambar"}</Button>
          </div>
          {picking && (
            <div className="picker">
              <AssetLibrary selected={p.assetId} onPick={(id) => {
                setProps({ assetId: id });
                setPicking(false);
              }} />
            </div>
          )}
          <div className="field">
            <span className="field-label">Isi kotak</span>
            <Segmented value={p.fit || "contain"} onChange={(v) => setProps({ fit: v })} options={[["contain", "Pas"], ["cover", "Penuh"], ["fill", "Tarik"]]} />
          </div>
          <NumberField label="Transparan" suffix="%" value={p.opacity ?? 100} min={0} max={100} onChange={(v) => setProps({ opacity: v })} />
          <NumberField label="Sudut bulat" suffix="px" value={p.radius ?? 0} min={0} max={500} onChange={(v) => setProps({ radius: v })} />
        </>
      );
    case "text":
      return (
        <>
          <label>
            Teks
            <textarea rows={3} maxLength={200} value={p.text ?? ""} onChange={(e) => setProps({ text: e.target.value })} />
          </label>
          <NumberField label="Ukuran huruf maks" suffix="px (mengecil sendiri)" value={p.size ?? 64} min={12} max={400} onChange={(v) => setProps({ size: v })} />
          <label className="color-field">
            Warna
            <input type="color" value={p.color || "#ffffff"} onChange={(e) => setProps({ color: e.target.value })} />
          </label>
          <div className="field">
            <span className="field-label">Rata</span>
            <Segmented value={p.align || "center"} onChange={(v) => setProps({ align: v })} options={[["left", "Kiri"], ["center", "Tengah"], ["right", "Kanan"]]} />
          </div>
          <div className="field">
            <span className="field-label">Gaya</span>
            <Segmented value={p.style || "outline"} onChange={(v) => setProps({ style: v })} options={[["outline", "Garis"], ["panel", "Panel"], ["plain", "Polos"]]} />
          </div>
        </>
      );
    case "donate":
      return (
        <>
          <DonationStylePick value={p.styleId || ""} onChange={(v) => setProps({ styleId: v })} />
          <Toggle label="Bacakan TTS di widget ini" checked={p.tts ?? true} onChange={(v) => setProps({ tts: v })} />
          <NumberField label="Tampil" suffix="detik" value={p.duration ?? 6} min={1} max={30} onChange={(v) => setProps({ duration: v })} />
          <NumberField label="Harga media share" suffix="rupiah per detik" value={p.mediaRate ?? 200} min={1} max={1000000} onChange={(v) => setProps({ mediaRate: v })} />
          <NumberField label="Durasi media maksimal" suffix="detik" value={p.mediaMax ?? 60} min={1} max={300} onChange={(v) => setProps({ mediaMax: v })} />
        </>
      );
    case "gifts":
      return (
        <>
          <label>
            Judul
            <input maxLength={40} value={p.title ?? ""} placeholder="(tanpa judul)" onChange={(e) => setProps({ title: e.target.value })} />
          </label>
          <NumberField label="Gift per halaman" value={p.perPage ?? 5} min={1} max={12} onChange={(v) => setProps({ perPage: v })} />
          <NumberField label="Ganti halaman tiap" suffix="detik" value={p.pageSec ?? 8} min={3} max={60} onChange={(v) => setProps({ pageSec: v })} />
          <div className="field">
            <span className="field-label">Urutan</span>
            <Segmented value={p.sort || "cheap"} onChange={(v) => setProps({ sort: v })} options={[["cheap", "Termurah dulu"], ["dear", "Termahal dulu"]]} />
          </div>
          <Toggle label="Tampilkan harga koin" checked={p.showCoins ?? true} onChange={(v) => setProps({ showCoins: v })} />
          <PanelLink to="gift">Atur gift dan efeknya di Interaksi gift</PanelLink>
        </>
      );
    case "music":
      return (
        <>
          <Toggle label="Tampilkan antrean berikutnya" checked={p.showQueue ?? true} onChange={(v) => setProps({ showQueue: v })} />
          {(p.showQueue ?? true) && <NumberField label="Jumlah antrean" value={p.queueCount ?? 3} min={1} max={8} onChange={(v) => setProps({ queueCount: v })} />}
          <Toggle label="Tampilkan sampul video" checked={p.cover ?? true} onChange={(v) => setProps({ cover: v })} />
          <Toggle label="Tampilkan notifikasi request (diterima/ditolak)" checked={p.notes ?? true} onChange={(v) => setProps({ notes: v })} />
          <PanelLink to="musik">Atur request lagu</PanelLink>
        </>
      );
    case "comments":
      return (
        <>
          <Toggle label="Tampilkan komentar yang dibacakan sebagai teks" checked={p.caption ?? true} onChange={(v) => setProps({ caption: v })} />
          {(p.caption ?? true) && <NumberField label="Teks tampil" suffix="detik" value={p.captionSec ?? 6} min={2} max={20} onChange={(v) => setProps({ captionSec: v })} />}
          <PanelLink to="tts">Atur cara komentar dibacakan</PanelLink>
        </>
      );
    default:
      return null;
  }
}

export default function OverlayEditor() {
  const { id } = useParams();
  const [overlay, setOverlay] = useState(null);
  const [name, setName] = useState("");
  const [aspect, setAspect] = useState("16:9");
  const [items, setItems] = useState([]);
  const [savedKey, setSavedKey] = useState("");
  const [selected, setSelected] = useState(null);
  const [snap, setSnap] = useState(true);
  const [picker, setPicker] = useState(false);
  const [menu, setMenu] = useState(null); // { x, y, itemId, at } right-click menu
  const [renaming, setRenaming] = useState(null); // item id whose name is being edited in the list
  const [guides, setGuides] = useState({ x: null, y: null });
  const [msg, setMsg] = useState({ text: "", ok: true });
  const [error, setError] = useState("");
  const [stageW, setStageW] = useState(800);
  const stageRef = useRef(null);
  const drag = useRef(null);
  const bus = useMemo(createBus, []);
  const catalog = useGiftCatalog();

  const canvas = CANVAS[aspect];
  const dirty = overlay !== null && keyOf(name, aspect, items) !== savedKey;
  const sel = items.find((i) => i.id === selected) || null;

  const apply = useCallback((o) => {
    setOverlay(o);
    setName(o.name);
    setAspect(o.aspect);
    setItems(o.items || []);
    setSavedKey(keyOf(o.name, o.aspect, o.items || []));
  }, []);

  useEffect(() => {
    api(`/api/streamer/overlays/${id}`).then(apply).catch((e) => setError(e.message));
  }, [id, apply]);

  const [donationStyles, setDonationStyles] = useState([]);
  const [giftList, setGiftList] = useState([]);
  const loadLinked = useCallback(() => {
    api("/api/streamer/donation-styles").then((r) => setDonationStyles(r?.items ?? [])).catch(() => {});
    api("/api/streamer/gift-list").then((r) => setGiftList(r?.items ?? [])).catch(() => {});
  }, []);
  useEffect(loadLinked, [loadLinked]);
  // the floating settings windows, back to front: { key: a SIDE_PANELS key, min: minimized }
  // they survive a reload: which ones were open, minimized, and in what order
  const [wins, setWins] = useState(() => {
    try {
      const w = JSON.parse(localStorage.getItem("bv.editor.wins"));
      return Array.isArray(w) ? w.filter((x) => SIDE_PANELS[x?.key]).map((x) => ({ key: x.key, min: Boolean(x.min), pin: Boolean(x.pin) })) : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("bv.editor.wins", JSON.stringify(wins));
    } catch {
      /* private window: not remembered */
    }
  }, [wins]);
  const [order, setOrder] = useState(() => {
    try {
      const o = JSON.parse(localStorage.getItem("bv.editor.taskbar"));
      return Array.isArray(o) ? o.filter((k) => SIDE_PANELS[k]) : [];
    } catch {
      return [];
    }
  }); // taskbar order: first opened first
  useEffect(() => {
    try {
      localStorage.setItem("bv.editor.taskbar", JSON.stringify(order));
    } catch {
      /* not remembered */
    }
  }, [order]);
  useEffect(() => {
    setOrder((o) => {
      const keep = o.filter((k) => wins.some((w) => w.key === k));
      const add = wins.map((w) => w.key).filter((k) => !keep.includes(k));
      return add.length || keep.length !== o.length ? [...keep, ...add] : o;
    });
  }, [wins]);
  // Like a desktop: the editor page is the "home screen". A click on it minimizes every window
  // that is not pinned into the taskbar; a pinned one stays open, always on top.
  const [focused, setFocused] = useState(() => [...wins].reverse().find((w) => !w.min)?.key ?? null);
  const raise = useCallback((key) => setFocused(key), []);
  useEffect(() => {
    const onDown = (e) => {
      if (e.target.closest?.(".float, .taskbar, .ctx, .modal-back, .mp, .mp-ghost")) return;
      setFocused(null);
      setWins((ws) => (ws.some((w) => !w.min && !w.pin) ? ws.map((w) => (w.pin ? w : { ...w, min: true })) : ws));
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, []);
  const zOf = (w, i) => (w.pin ? 840 : 800) + i;
  const pinSide = useCallback((key) => setWins((ws) => ws.map((w) => (w.key === key ? { ...w, pin: !w.pin } : w))), []);
  const setSide = useCallback((key) => {
    setWins((ws) => {
      const old = ws.find((w) => w.key === key);
      return [...ws.filter((w) => w.key !== key), { key, min: false, pin: Boolean(old?.pin) }];
    });
    raise(key);
  }, [raise]);
  const closeSide = useCallback((key) => {
    setWins((ws) => ws.filter((w) => w.key !== key));
    loadLinked(); // styles or gifts may have changed in it
  }, [loadLinked]);
  const minimizeSide = useCallback((key) => setWins((ws) => ws.map((w) => (w.key === key ? { ...w, min: true } : w))), []);
  const focusSide = useCallback((key) => {
    setWins((ws) => (ws[ws.length - 1]?.key === key ? ws : [...ws.filter((w) => w.key !== key), ws.find((w) => w.key === key)]));
    raise(key);
  }, [raise]);
  const topSide = wins.some((w) => w.key === focused && !w.min) ? focused : null; // the window in focus
  const clickTask = (key) => {
    const w = wins.find((x) => x.key === key);
    if (w && !w.min && key === topSide) minimizeSide(key);
    else setSide(key);
  };

  // gifts and test gifts also play in the editor preview
  useOverlayEvents(overlay?.token, {
    onGift: (g) => bus.emit({ ...g, type: "gift" }),
    onDonation: (d) => bus.emit({ type: "donation", ...d }),
    onState: (s) => bus.emit({ type: "state", ...s }),
    onMusic: (m) => bus.emit({ type: "music", ...m, got: Date.now() }),
    onMusicNote: (n) => bus.emit({ type: "musicNote", ...n }),
  }, { editor: true });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => setStageW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [overlay]);

  // ---------------------------------------------------------------- autosave
  // Like a spreadsheet: every change is saved by itself a moment after the last edit. A save
  // that fails is tried again; edits made while a save runs go out in the next one.
  const [autosave, setAutosave] = useState({ status: "saved", at: null, error: "" }); // saving | saved | error
  const latest = useRef({ name, aspect, items, dirty });
  latest.current = { name, aspect, items, dirty };
  const saving = useRef(false);
  const bodyOf = () => ({ name: latest.current.name.trim() || "Overlay", aspect: latest.current.aspect, items: latest.current.items });

  const saveNow = useCallback(async () => {
    if (saving.current) return;
    const { name: n, aspect: asp, items: its } = latest.current;
    const key = keyOf(n, asp, its);
    saving.current = true;
    setAutosave((s) => ({ ...s, status: "saving" }));
    try {
      const o = await api(`/api/streamer/overlays/${id}`, { method: "PUT", body: { name: n.trim() || "Overlay", aspect: asp, items: its } });
      setOverlay(o);
      setSavedKey(key); // what was sent: newer edits stay unsaved and go in the next round
      setAutosave({ status: "saved", at: new Date(), error: "" });
    } catch (e) {
      setAutosave({ status: "error", at: null, error: e.message });
    } finally {
      saving.current = false;
    }
  }, [id]);

  useEffect(() => {
    if (!dirty) return undefined;
    const t = setTimeout(saveNow, autosave.status === "error" ? 5000 : 900);
    return () => clearTimeout(t);
  }, [dirty, name, aspect, items, autosave.status, saveNow]);

  // closing the tab or leaving the page right after an edit still sends it
  useEffect(() => {
    const flush = () => {
      if (!latest.current.dirty) return;
      fetch(`/api/streamer/overlays/${id}`, {
        method: "PUT", credentials: "same-origin", keepalive: true,
        headers: { "content-type": "application/json" }, body: JSON.stringify(bodyOf()),
      }).catch(() => {});
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const maxH = aspect === "9:16" ? Math.max(360, window.innerHeight * 0.78) : Infinity;
  const scale = Math.min(stageW / canvas.w, maxH / canvas.h);

  const update = useCallback((itemId, patch) => setItems((list) => list.map((i) => (i.id === itemId ? { ...i, ...patch } : i))), []);
  const setProps = (patch) => sel && update(sel.id, { props: { ...sel.props, ...patch } });

  const add = (type) => {
    const it = makeItem(type, canvas, items);
    setItems([...items, it]);
    setSelected(it.id);
  };
  const remove = (itemId) => {
    setItems((list) => list.filter((i) => i.id !== itemId));
    setSelected((s) => (s === itemId ? null : s));
  };
  const duplicate = (it) => {
    const copy = { ...it, id: newItemId(), name: `${it.name} (2)`.slice(0, 40), x: it.x + 30, y: it.y + 30, props: { ...it.props } };
    setItems((list) => [...list, copy]);
    setSelected(copy.id);
  };
  // Salin / Tempel inside the editor (Ctrl+C / Ctrl+V): a copy of the widget, not the system clipboard
  const clip = useRef(null);
  const paste = (at) => {
    const src = clip.current;
    if (!src) return;
    const x = at ? Math.round(at.x - src.w / 2) : src.x + 30;
    const y = at ? Math.round(at.y - src.h / 2) : src.y + 30;
    const it = { ...src, id: newItemId(), name: src.name.slice(0, 40), x: clamp(x, -src.w + 20, canvas.w - 20), y: clamp(y, -src.h + 20, canvas.h - 20), props: { ...src.props } };
    clip.current = { ...src, x: it.x, y: it.y };
    setItems((list) => [...list, it]);
    setSelected(it.id);
  };
  const toEdge = (itemId, front) => setItems((list) => {
    const it = list.find((x) => x.id === itemId);
    if (!it) return list;
    const rest = list.filter((x) => x.id !== itemId);
    return front ? [...rest, it] : [it, ...rest];
  });
  const move = (itemId, dir) => setItems((list) => {
    const i = list.findIndex((x) => x.id === itemId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return list;
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });

  const changeAspect = (next) => {
    if (next === aspect) return;
    const from = CANVAS[aspect];
    const to = CANVAS[next];
    setItems((list) => list.map((i) => {
      const w = Math.min(i.w, to.w);
      const h = Math.min(i.h, to.h);
      return { ...i, w, h, x: clamp(Math.round((i.x / from.w) * to.w), 0, to.w - w), y: clamp(Math.round((i.y / from.h) * to.h), 0, to.h - h) };
    }));
    setAspect(next);
  };

  // ---------------------------------------------------------------- drag / resize
  const snapAxis = (start, size, limit, threshold) => {
    // edges and centre of the box snap to the canvas edges and centre
    for (const target of [0, limit / 2, limit]) {
      for (const [edge, off] of [[start, 0], [start + size / 2, size / 2], [start + size, size]]) {
        if (Math.abs(edge - target) <= threshold) return { value: target - off, guide: target };
      }
    }
    return { value: snap ? Math.round(start / GRID) * GRID : start, guide: null };
  };

  const onPointerDown = (e, it, dir) => {
    if (e.button !== 0 || it.locked) return;
    e.preventDefault();
    e.stopPropagation();
    setSelected(it.id);
    drag.current = { id: it.id, dir, px: e.clientX, py: e.clientY, start: { x: it.x, y: it.y, w: it.w, h: it.h } };
    const onMove = (ev) => {
      const d = drag.current;
      if (!d) return;
      const dx = (ev.clientX - d.px) / scale;
      const dy = (ev.clientY - d.py) / scale;
      const s = d.start;
      let { x, y, w, h } = s;
      const threshold = 8 / scale;
      if (!d.dir) {
        const sx = snapAxis(s.x + dx, s.w, canvas.w, ev.altKey ? -1 : threshold);
        const sy = snapAxis(s.y + dy, s.h, canvas.h, ev.altKey ? -1 : threshold);
        x = sx.value;
        y = sy.value;
        setGuides({ x: sx.guide, y: sy.guide });
      } else {
        const r = (v) => (snap && !ev.altKey ? Math.round(v / GRID) * GRID : Math.round(v));
        if (d.dir.includes("e")) w = r(s.w + dx);
        if (d.dir.includes("s")) h = r(s.h + dy);
        if (d.dir.includes("w")) {
          w = r(s.w - dx);
          x = s.x + s.w - Math.max(20, w);
        }
        if (d.dir.includes("n")) {
          h = r(s.h - dy);
          y = s.y + s.h - Math.max(20, h);
        }
        w = Math.max(20, w);
        h = Math.max(20, h);
        if (ev.shiftKey && d.dir.length === 2) {
          // keep the shape (corner handles)
          const ratio = s.w / s.h;
          if (w / h > ratio) w = Math.round(h * ratio);
          else h = Math.round(w / ratio);
          if (d.dir.includes("w")) x = s.x + s.w - w;
          if (d.dir.includes("n")) y = s.y + s.h - h;
        }
      }
      x = clamp(Math.round(x), -w + 20, canvas.w - 20);
      y = clamp(Math.round(y), -h + 20, canvas.h - 20);
      update(d.id, { x, y, w: Math.min(w, canvas.w), h: Math.min(h, canvas.h) });
    };
    const onUp = () => {
      drag.current = null;
      setGuides({ x: null, y: null });
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  // arrow keys nudge (shift = 10 px), Delete removes, Esc deselects
  useEffect(() => {
    const onKey = (e) => {
      if (picker || menu || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.closest?.(".float")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && clip.current) {
        e.preventDefault();
        paste(null);
        return;
      }
      if (!sel) return;
      const step = e.shiftKey ? 10 : 1;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[e.key]) {
        e.preventDefault();
        if (sel.locked) return;
        const [dx, dy] = moves[e.key];
        update(sel.id, { x: clamp(sel.x + dx, -sel.w + 20, canvas.w - 20), y: clamp(sel.y + dy, -sel.h + 20, canvas.h - 20) });
      } else if (e.key === "Delete") {
        remove(sel.id);
      } else if (e.key === "F2") {
        e.preventDefault();
        setRenaming(sel.id);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        duplicate(sel);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && !window.getSelection()?.toString()) {
        clip.current = { ...sel, props: { ...sel.props } };
      } else if (e.key === "Escape") {
        setSelected(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sel, picker, menu, canvas, update]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- actions
  const save = async () => {
    await saveNow();
  };

  const [mediaTest, setMediaTest] = useState(false);
  const testDonate = async (media = "") => {
    try {
      const { hasWidget, tts } = await sendTestDonation(id, items, media);
      setMediaTest(false);
      if (!hasWidget) setMsg({ text: "Terkirim, tapi overlay ini belum punya widget Donasi. Tambahkan lewat “Tambah sumber”.", ok: false });
      else if (tts) setMsg({ text: `Terkirim. ${ttsNote(tts)}`, ok: false });
      else if (dirty) setMsg({ text: "Terkirim. Perubahan terbaru sedang disimpan otomatis.", ok: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    }
  };

  const test = async () => {
    try {
      await sendTestGift(id);
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    }
  };

  const openPreview = () => {
    window.open(`${overlayUrl(overlay.token)}?preview=true`, `bv-preview-${id}`);
  };

  const rotate = async () => {
    if (!window.confirm("Buat link baru? Link lama langsung berhenti, jadi harus dipasang ulang di TikTok LIVE Studio / OBS.")) return;
    try {
      const r = await api(`/api/streamer/overlays/${id}/token`, { method: "POST" });
      setOverlay((o) => ({ ...o, token: r.token }));
      toast("Link baru dibuat. Link lama tidak berlaku lagi.");
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    }
  };

  const copy = async (itemId) => {
    if (await copyText(overlayUrl(overlay.token, itemId))) toast(itemId ? "Link item disalin." : "Link overlay disalin.");
  };

  // ---------------------------------------------------------------- right-click menu
  const openMenu = (e, it, at = null) => {
    e.preventDefault();
    e.stopPropagation();
    if (it) setSelected(it.id);
    setMenu({ x: e.clientX, y: e.clientY, itemId: it?.id ?? null, at });
  };
  const canvasPoint = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * canvas.w, y: ((e.clientY - r.top) / r.height) * canvas.h };
  };
  const menuItems = () => {
    const it = items.find((x) => x.id === menu?.itemId);
    if (!it) {
      return [
        { label: "Tambah sumber", icon: Plus, onSelect: () => setPicker(true) },
        { label: "Tempel di sini", icon: ClipboardPaste, hint: "Ctrl+V", disabled: !clip.current, onSelect: () => paste(menu.at) },
        "-",
        { label: snap ? "Matikan nempel ke grid" : "Nyalakan nempel ke grid", icon: Magnet, onSelect: () => setSnap(!snap) },
      ];
    }
    const i = items.indexOf(it);
    const panel = TYPE_PANEL[it.type];
    return [
      ...(panel ? [{ label: "Pengaturan lanjutan", icon: Settings2, onSelect: () => setSide(panel) }, "-"] : []),
      { label: "Ganti nama", icon: PencilLine, hint: "F2", onSelect: () => setRenaming(it.id) },
      { label: "Duplikat", icon: CopyPlus, hint: "Ctrl+D", onSelect: () => duplicate(it) },
      { label: "Salin", icon: Copy, hint: "Ctrl+C", onSelect: () => { clip.current = { ...it, props: { ...it.props } }; } },
      { label: "Tempel", icon: ClipboardPaste, hint: "Ctrl+V", disabled: !clip.current, onSelect: () => paste(null) },
      "-",
      { label: "Bawa ke paling depan", icon: BringToFront, disabled: i === items.length - 1, onSelect: () => toEdge(it.id, true) },
      { label: "Bawa ke depan", icon: ArrowUp, disabled: i === items.length - 1, onSelect: () => move(it.id, 1) },
      { label: "Kirim ke belakang", icon: ArrowDown, disabled: i === 0, onSelect: () => move(it.id, -1) },
      { label: "Kirim ke paling belakang", icon: SendToBack, disabled: i === 0, onSelect: () => toEdge(it.id, false) },
      "-",
      { label: "Tengahkan", icon: Crosshair, disabled: it.locked, onSelect: () => update(it.id, { x: Math.round((canvas.w - it.w) / 2), y: Math.round((canvas.h - it.h) / 2) }) },
      { label: "Tengahkan horizontal", icon: MoveHorizontal, disabled: it.locked, onSelect: () => update(it.id, { x: Math.round((canvas.w - it.w) / 2) }) },
      { label: "Tengahkan vertikal", icon: MoveVertical, disabled: it.locked, onSelect: () => update(it.id, { y: Math.round((canvas.h - it.h) / 2) }) },
      "-",
      { label: it.hidden ? "Tampilkan" : "Sembunyikan", icon: it.hidden ? Eye : EyeOff, onSelect: () => update(it.id, { hidden: !it.hidden }) },
      { label: it.locked ? "Buka kunci posisi" : "Kunci posisi", icon: it.locked ? LockOpen : Lock, onSelect: () => update(it.id, { locked: !it.locked }) },
      { label: "Salin link item ini", icon: Link2, onSelect: () => copy(it.id) },
      "-",
      { label: "Hapus", icon: Trash2, hint: "Del", danger: true, onSelect: () => remove(it.id) },
    ];
  };

  if (error) return <div className="banner">{error} · <Link to="/streamers/overlays">kembali</Link></div>;
  if (!overlay) return <div className="loading">Memuat…</div>;

  return (
    <OpenPanel.Provider value={setSide}><DonationStylesContext.Provider value={donationStyles}><GiftListContext.Provider value={giftList}>
    <div className="editor">
      <div className="editor-top">
      <header className="editor-head">
        <Link to="/streamers/overlays" className="back"><ArrowLeft size={16} aria-hidden /> Overlay</Link>
        <input className="editor-name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} aria-label="Nama overlay" />
        <Segmented value={aspect} onChange={changeAspect} options={[["16:9", "16:9"], ["9:16", "9:16"]]} />
        <div className="grow" />
        <div className="test-group">
          <Button variant="secondary" size="sm" onClick={test} title="Kirim gift contoh ke overlay ini (tidak ke game)"><Gift size={16} /> Tes gift</Button>
          <Button variant="secondary" size="sm" onClick={() => testDonate()} title="Kirim donasi contoh (tanpa video) ke overlay ini"><HandCoins size={16} /> Tes donasi</Button>
          <Button variant="secondary" size="sm" onClick={() => setMediaTest(true)} title="Kirim donasi contoh dengan video ke overlay ini"><Clapperboard size={16} /> Tes media share</Button>
        </div>
        <SaveStatus state={autosave} dirty={dirty} onRetry={save} />
      </header>

      <div className="url-bar">
        <span className="field-label">Link overlay</span>
        <code className="mono">{overlayUrl(overlay.token)}</code>
        <Button size="sm" onClick={() => copy()}>Salin</Button>
        <Button variant="secondary" size="sm" onClick={openPreview} title="Buka overlay di tab baru, lengkap dengan tombol tes">Preview di browser</Button>
        <Button variant="secondary" size="sm" onClick={rotate}>Buat link baru</Button>
        <span className="dim">Ukuran sumber {canvas.w}×{canvas.h}</span>
      </div>
      </div>
      {msg.text && <p className={msg.ok ? "ok-text" : "note"}>{msg.text}</p>}

      <div className="editor-grid">
        <aside className="editor-side source-side">
          <div className="side-title"><span>Sumber</span> <span className="count">{items.length}</span></div>
          <div className="layers">
            {[...items].reverse().map((it) => (
              <div key={it.id} className={"layer" + (it.id === selected ? " on" : "") + (it.hidden ? " hidden" : "")} onClick={() => setSelected(it.id)} onContextMenu={(e) => openMenu(e, it)}>
                <TypeIcon type={it.type} size={15} />
                {renaming === it.id
                  ? <LayerRename name={it.name} onDone={(v) => { if (v !== null) update(it.id, { name: v }); setRenaming(null); }} />
                  : <span className="layer-name" title="Klik dua kali untuk ganti nama" onDoubleClick={(e) => { e.stopPropagation(); setRenaming(it.id); }}>{it.name}</span>}
                <button type="button" className={"icon-plain" + (it.hidden ? " active" : "")} title={it.hidden ? "Tampilkan" : "Sembunyikan"} aria-pressed={it.hidden} onClick={(e) => {
                  e.stopPropagation();
                  update(it.id, { hidden: !it.hidden });
                }}>{it.hidden ? <EyeOff size={15} /> : <Eye size={15} />}</button>
                <button type="button" className={"icon-plain" + (it.locked ? " active" : "")} title={it.locked ? "Buka kunci posisi" : "Kunci posisi"} aria-pressed={it.locked} onClick={(e) => {
                  e.stopPropagation();
                  update(it.id, { locked: !it.locked });
                }}>{it.locked ? <Lock size={15} /> : <LockOpen size={15} />}</button>
              </div>
            ))}
            {items.length === 0 && <p className="dim">Belum ada sumber. Tambah dari tombol di bawah.</p>}
          </div>
          <button type="button" className="add-source" onClick={() => setPicker(true)}><Plus size={16} /> Tambah sumber</button>
          <div className="side-foot">
            <Toggle label={<><Magnet size={14} /> Nempel ke grid</>} checked={snap} onChange={setSnap} />
            <p className="hint">Geser untuk pindah, tarik sudut untuk ubah ukuran. Shift jaga bentuk, Alt tanpa nempel, panah geser 1 px. Sumber terkunci tidak bisa digeser.</p>
          </div>
        </aside>

        <div className="stage" ref={stageRef}>
          <div className="stage-frame" style={{ width: canvas.w * scale, height: canvas.h * scale }}
            onPointerDown={(e) => e.target === e.currentTarget && setSelected(null)}>
            <div className="ov-canvas editor-canvas" style={{ width: canvas.w, height: canvas.h, transform: `scale(${scale})` }}
              onPointerDown={(e) => e.target === e.currentTarget && setSelected(null)}
              onContextMenu={(e) => openMenu(e, null, canvasPoint(e))}>
              {items.map((it) => (
                <div key={it.id} className={"ov-box edit-box" + (it.id === selected ? " selected" : "") + (it.hidden ? " is-hidden" : "") + (it.locked ? " is-locked" : "")}
                  style={{ left: it.x, top: it.y, width: it.w, height: it.h, "--inv": 1 / scale }}
                  onPointerDown={(e) => onPointerDown(e, it, null)}
                  onContextMenu={(e) => openMenu(e, it)}>
                  <Widget item={it} bus={bus} catalog={catalog} preview />
                  {it.id === selected && !it.locked && HANDLES.map((h) => (
                    <span key={h} className={"handle " + h} onPointerDown={(e) => onPointerDown(e, it, h)} />
                  ))}
                  {it.id === selected && <span className="box-size">{it.w}×{it.h}</span>}
                </div>
              ))}
              {guides.x !== null && <div className="guide v" style={{ left: guides.x, "--inv": 1 / scale }} />}
              {guides.y !== null && <div className="guide h" style={{ top: guides.y, "--inv": 1 / scale }} />}
            </div>
          </div>
        </div>

        <aside className="editor-side props">
          {!sel && <p className="dim">Pilih item di kanvas atau di daftar lapisan untuk mengatur posisi dan isinya.</p>}
          {sel && (
            <>
              <div className="side-title"><TypeIcon type={sel.type} size={18} /> {WIDGETS[sel.type].label}</div>
              <label>
                Nama
                <input maxLength={40} value={sel.name} onChange={(e) => update(sel.id, { name: e.target.value })} />
              </label>
              <div className="num-grid">
                <NumberField label="X" value={sel.x} min={-sel.w + 20} max={canvas.w - 20} onChange={(v) => update(sel.id, { x: v })} />
                <NumberField label="Y" value={sel.y} min={-sel.h + 20} max={canvas.h - 20} onChange={(v) => update(sel.id, { y: v })} />
                <NumberField label="Lebar" value={sel.w} min={20} max={canvas.w} onChange={(v) => update(sel.id, { w: v })} />
                <NumberField label="Tinggi" value={sel.h} min={20} max={canvas.h} onChange={(v) => update(sel.id, { h: v })} />
              </div>
              <div className="row">
                <Button variant="secondary" size="sm" onClick={() => update(sel.id, { x: Math.round((canvas.w - sel.w) / 2) })}><MoveHorizontal size={15} aria-hidden /> Tengah</Button>
                <Button variant="secondary" size="sm" onClick={() => update(sel.id, { y: Math.round((canvas.h - sel.h) / 2) })}><MoveVertical size={15} aria-hidden /> Tengah</Button>
              </div>
              <TypeProps key={sel.id} item={sel} setProps={setProps} />
              <div className="side-title">Link item ini saja</div>
              <p className="hint">Untuk dipasang terpisah di TikTok LIVE Studio / OBS. Atur ukuran sumbernya {sel.w}×{sel.h}.</p>
              <Button size="sm" onClick={() => copy(sel.id)}>Salin link item</Button>
              <div className="row layer-actions">
                <Button variant="secondary" size="sm" onClick={() => move(sel.id, 1)} title="Ke depan"><ArrowUp size={15} aria-hidden /> Depan</Button>
                <Button variant="secondary" size="sm" onClick={() => move(sel.id, -1)} title="Ke belakang"><ArrowDown size={15} aria-hidden /> Belakang</Button>
                <Button variant="secondary" size="sm" onClick={() => duplicate(sel)}>Duplikat</Button>
                <Button variant="danger" size="sm" onClick={() => remove(sel.id)}>Hapus</Button>
              </div>
            </>
          )}
        </aside>
      </div>

      {picker && <SourcePicker count={items.length} onAdd={(type) => { add(type); setPicker(false); }} onClose={() => setPicker(false)} />}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems()} onClose={() => setMenu(null)} />}
      {wins.map((w, z) => {
        const p = SIDE_PANELS[w.key];
        return (
          <FloatingPanel key={w.key} id={"editor-" + w.key} task={w.key} title={p.title} icon={p.icon} width={p.width} z={zOf(w, z)}
            active={w.key === topSide} minimized={w.min} onFocus={() => focusSide(w.key)} pinned={w.pin} onPin={() => pinSide(w.key)}
            onMinimize={() => minimizeSide(w.key)} onClose={() => closeSide(w.key)}>
            <Suspense fallback={<p className="dim">Memuat…</p>}>{p.render()}</Suspense>
          </FloatingPanel>
        );
      })}
      {/* taskbar buttons keep the order the windows were first opened in */}
      <Taskbar wins={order.filter((k) => wins.some((w) => w.key === k)).map((k) => {
        const w = wins.find((x) => x.key === k);
        return { key: k, title: SIDE_PANELS[k].title, icon: SIDE_PANELS[k].icon, min: w.min, pin: w.pin, active: k === topSide };
      })} onClick={clickTask} />
      {mediaTest && <MediaTestDialog onSend={testDonate} onClose={() => setMediaTest(false)} />}
    </div>
    </GiftListContext.Provider></DonationStylesContext.Provider></OpenPanel.Provider>
  );
}
