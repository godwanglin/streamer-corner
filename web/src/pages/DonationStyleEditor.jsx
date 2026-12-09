import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Clapperboard, Coins, MessageCircle, Ruler, Sparkles, Square, Tag, User, Play } from "lucide-react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api.js";
import AssetLibrary from "../overlay/AssetLibrary.jsx";
import { FittedDonation, MediaPlaceholder } from "../overlay/DonationCard.jsx";
import { ttsNote } from "../overlay/testTools.jsx";
import { ANIM_IN, ANIM_OUT, FONTS, TEMPLATES, WEIGHTS, loadFont, newStyleId, normalizeStyle } from "../overlay/donationStyle.js";
import { Button } from "../components/Button.jsx";

const MODES = [
  ["text", "Teks biasa", "Tampilan saat donasi hanya berisi nama, nominal, dan pesan."],
  ["media", "Dengan media share", "Tampilan saat donatur ikut mengirim video (YouTube, TikTok, dan lainnya)."],
];

// ------------------------------------------------------------------ small controls

function Section({ icon: Icon, title, children, open = false }) {
  return (
    <details className="ds-section" open={open}>
      <summary><Icon size={17} aria-hidden /> {title}</summary>
      <div className="ds-body">{children}</div>
    </details>
  );
}

function Slider({ label, value, min, max, step = 1, suffix = "px", onChange }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (text.trim() !== "" && Number.isFinite(n)) onChange(Math.min(max, Math.max(min, Math.round(n))));
    else setText(String(value));
  };
  return (
    <div className="ds-slider">
      <span className="ds-label">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} style={{ "--p": `${max > min ? ((value - min) / (max - min)) * 100 : 0}%` }} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} />
      <span className="ds-num">
        <input inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} aria-label={`${label} (angka)`} />
        <em>{suffix}</em>
      </span>
    </div>
  );
}

function Color({ label, value, onChange }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <div className="ds-color">
      <span className="ds-label">{label}</span>
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} />
      <input className="ds-hex" value={text} maxLength={7} spellCheck={false} aria-label={`${label} (kode warna)`}
        onChange={(e) => {
          setText(e.target.value);
          if (/^#[0-9a-f]{6}$/i.test(e.target.value)) onChange(e.target.value.toLowerCase());
        }}
        onBlur={() => setText(value)} />
    </div>
  );
}

function Choice({ label, value, options, onChange }) {
  return (
    <div className="ds-choice">
      <span className="ds-label">{label}</span>
      <div className="segmented">
        {options.map(([v, l]) => (
          <button key={v} type="button" className={value === v ? "on" : ""} onClick={() => onChange(v)}>{l}</button>
        ))}
      </div>
    </div>
  );
}

function Pick({ label, value, options, onChange, fontPreview = false }) {
  return (
    <label className="ds-pick">
      <span className="ds-label">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v} style={fontPreview && v ? { fontFamily: v } : undefined}>{l}</option>
        ))}
      </select>
    </label>
  );
}

function Check({ label, checked, onChange }) {
  return (
    <label className="toggle ds-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

const CHIPS = [["{nama}", "nama"], ["{nominal}", "nominal"], ["{angka}", "angka saja"], ["{pesan}", "pesan"]];

function TemplateText({ label, value, onChange }) {
  const ref = useRef(null);
  const insert = (token) => {
    const el = ref.current;
    const at = el ? el.selectionStart ?? value.length : value.length;
    const end = el ? el.selectionEnd ?? at : at;
    onChange((value.slice(0, at) + token + value.slice(end)).slice(0, 80));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };
  return (
    <div className="ds-tpl">
      <label>
        <span className="ds-label">{label}</span>
        <input ref={ref} value={value} maxLength={80} onChange={(e) => onChange(e.target.value)} />
      </label>
      <div className="ds-chips">
        <span>Sisipkan:</span>
        {CHIPS.map(([t, l]) => <button key={t} type="button" className="ds-chip" onClick={() => insert(t)}>{l}</button>)}
      </div>
    </div>
  );
}

const FONT_OPTIONS = FONTS.map((f) => [f.name, f.name]);

function TextElement({ el, set, hint }) {
  return (
    <>
      <Check label="Tampilkan" checked={el.show} onChange={(v) => set("show", v)} />
      {el.show && (
        <>
          <TemplateText label="Isi tulisan" value={el.text} onChange={(v) => set("text", v)} />
          {hint && <p className="ds-hint">{hint}</p>}
          <Slider label="Ukuran huruf" value={el.size} min={8} max={240} onChange={(v) => set("size", v)} />
          <Color label="Warna huruf" value={el.color} onChange={(v) => set("color", v)} />
          <Pick label="Ketebalan" value={el.weight} options={WEIGHTS} onChange={(v) => set("weight", v)} />
          <Pick label="Font" value={el.font} options={[["", "Ikut font utama"], ...FONT_OPTIONS]} onChange={(v) => set("font", v)} fontPreview />
          <Slider label="Garis tepi huruf" value={el.outline} min={0} max={14} onChange={(v) => set("outline", v)} />
          {(el.outline > 0 || el.shadow) && <Color label="Warna garis/cahaya" value={el.outlineColor} onChange={(v) => set("outlineColor", v)} />}
          <Slider label="Maksimal baris" value={el.lines} min={1} max={6} suffix="baris" onChange={(v) => set("lines", v)} />
          <div className="ds-checks">
            <Check label="Cahaya" checked={el.shadow} onChange={(v) => set("shadow", v)} />
            <Check label="Miring" checked={el.italic} onChange={(v) => set("italic", v)} />
            <Check label="HURUF BESAR" checked={el.upper} onChange={(v) => set("upper", v)} />
          </div>
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ page

const keyOf = (s) => JSON.stringify(s);

export default function DonationStyleEditor() {
  const { sid } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [list, setList] = useState(null);
  const [style, setStyle] = useState(null);
  const [savedKey, setSavedKey] = useState("");
  const [mode, setMode] = useState("text");
  const [sample, setSample] = useState({ name: "budi.gaming", amount: 50000, message: "Semangat terus streamingnya bang!" });
  const [bg, setBg] = useState("check");
  const [play, setPlay] = useState({ key: 0, leaving: false });
  const [picking, setPicking] = useState(false);
  const [testLink, setTestLink] = useState("");
  const [msg, setMsg] = useState({ text: "", ok: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const previewRef = useRef(null);
  const [previewW, setPreviewW] = useState(520);
  const leaveTimer = useRef(null);

  useEffect(() => {
    api("/api/streamer/donation-styles")
      .then((r) => {
        const items = r?.items ?? [];
        setList(items);
        if (sid === "new") {
          const t = TEMPLATES.find((x) => x.id === params.get("template")) || TEMPLATES[0];
          const fresh = { ...structuredClone(t.style), id: newStyleId(), name: t.name };
          setStyle(fresh);
          setSavedKey("");
        } else {
          const found = items.find((s) => s.id === sid);
          if (!found) {
            setError("Gaya ini tidak ditemukan. Mungkin sudah dihapus.");
            return;
          }
          const s = normalizeStyle(found);
          setStyle(s);
          setSavedKey(keyOf(s));
        }
      })
      .catch((e) => setError(e.message));
  }, [sid, params]);

  useEffect(() => {
    const el = previewRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => setPreviewW(Math.max(200, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [style === null]);

  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  useEffect(() => FONTS.forEach((f) => loadFont(f.name)), []); // so the font list previews each font

  const dirty = style !== null && keyOf(style) !== savedKey;
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const m = style?.[mode];
  // set("card.color1", "#fff") changes the mode being edited
  const set = (path, value) => {
    setStyle((s) => {
      const next = structuredClone(s);
      const keys = path.split(".");
      let o = next[mode];
      for (const k of keys.slice(0, -1)) o = o[k];
      o[keys.at(-1)] = value;
      return next;
    });
  };
  const sub = (group) => (k, v) => set(`${group}.${k}`, v);

  const copyFromOther = () => {
    const other = mode === "text" ? "media" : "text";
    setStyle((s) => {
      const next = structuredClone(s);
      const { w, h, media } = next[mode];
      next[mode] = { ...structuredClone(s[other]), w, h, media };
      return next;
    });
    setMsg({ text: `Warna, font, dan teks disalin dari "${other === "text" ? "Teks biasa" : "Dengan media share"}". Ukuran tetap.`, ok: true });
  };

  const replay = () => {
    clearTimeout(leaveTimer.current);
    setPlay((p) => ({ key: p.key + 1, leaving: false }));
  };
  const playOut = () => {
    clearTimeout(leaveTimer.current);
    setPlay((p) => ({ ...p, leaving: true }));
    leaveTimer.current = setTimeout(() => setPlay((p) => ({ key: p.key + 1, leaving: false })), 900);
  };

  const save = async () => {
    if (!style.name.trim()) {
      setMsg({ text: "Isi nama gayanya dulu.", ok: false });
      return;
    }
    setBusy(true);
    try {
      const exists = list.some((s) => s.id === style.id);
      const items = exists ? list.map((s) => (s.id === style.id ? style : s)) : [...list, style];
      const r = await api("/api/streamer/donation-styles", { method: "PUT", body: { items } });
      setList(r.items);
      setSavedKey(keyOf(style));
      setMsg({ text: "Tersimpan. Overlay yang sedang tayang langsung ikut berubah.", ok: true });
      if (!exists) navigate(`/streamers/overlays/donation-styles/${style.id}`, { replace: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    try {
      const r = await api("/api/streamer/donation-styles/test", {
        method: "POST",
        body: { name: sample.name, amount: Number(sample.amount) || 0, message: sample.message, media: mode === "media" ? testLink.trim() || "https://www.youtube.com/watch?v=aqz-KE-bpKQ" : "" },
      });
      const note = ttsNote(r?.tts);
      setMsg({ text: (dirty ? "Donasi contoh terkirim, tapi perubahan belum disimpan. Overlay masih memakai versi tersimpan." : "Donasi contoh terkirim ke semua overlay kamu.") + (note ? ` ${note}` : ""), ok: !dirty && !note });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    }
  };

  const ev = useMemo(() => ({ ...sample, amount: Number(sample.amount) || 0 }), [sample]);

  if (error) {
    return (
      <>
        <header><h1>Gaya donasi</h1></header>
        <p className="note">{error}</p>
        <Link to="/streamers/overlays?tab=donasi"><ArrowLeft size={16} aria-hidden /> Kembali ke Gaya Donasi</Link>
      </>
    );
  }
  if (!style) return <div className="loading">Memuat…</div>;

  const previewH = Math.round(Math.min(560, Math.max(200, previewW * (m.h / m.w))));
  const modeInfo = MODES.find((x) => x[0] === mode);
  const card = m.card;

  return (
    <div className="ds-page">
      <div className="editor-head">
        <Link to="/streamers/overlays?tab=donasi" className="back" onClick={(e) => dirty && !window.confirm("Perubahan belum disimpan. Tetap keluar?") && e.preventDefault()}><ArrowLeft size={16} aria-hidden /> Gaya Donasi</Link>
        <input className="editor-name" maxLength={40} value={style.name} aria-label="Nama gaya" placeholder="Nama gaya"
          onChange={(e) => setStyle({ ...style, name: e.target.value })} />
        <span className="grow" />
        {dirty && <span className="ds-dirty">Belum disimpan</span>}
        <Button onClick={save} disabled={busy || !dirty}>{busy ? "Menyimpan…" : "Simpan"}</Button>
      </div>
      {msg.text && <p className={msg.ok ? "ok-text ds-msg" : "note ds-msg"}>{msg.text}</p>}

      <div className="ds-modes" role="tablist">
        {MODES.map(([v, l], i) => (
          <button key={v} role="tab" aria-selected={mode === v} className={"ds-mode" + (mode === v ? " on" : "")} onClick={() => { setMode(v); replay(); }}>{i ? <Clapperboard size={16} aria-hidden /> : <MessageCircle size={16} aria-hidden />} {l}</button>
        ))}
      </div>
      <p className="ds-mode-info">{modeInfo[2]} Setiap tampilan diatur terpisah.</p>

      <div className="ds-grid">
        <div className="ds-controls">
          <Button variant="secondary" size="sm" className="ds-copy" onClick={copyFromOther}>
            Samakan dengan tampilan “{mode === "text" ? "Dengan media share" : "Teks biasa"}”
          </Button>

          <Section icon={Ruler} title="Ukuran & susunan" open>
            <Slider label="Lebar kartu" value={m.w} min={200} max={1920} onChange={(v) => set("w", v)} />
            <Slider label="Tinggi kartu" value={m.h} min={80} max={1920} onChange={(v) => set("h", v)} />
            <p className="ds-hint">Ukuran dalam piksel layar 1920×1080. Di overlay, kartu mengecil sendiri agar muat di kotak widget.</p>
            <Slider label="Jarak ke tepi kartu" value={m.padding} min={0} max={160} onChange={(v) => set("padding", v)} />
            <Slider label="Jarak antar bagian" value={m.gap} min={0} max={120} onChange={(v) => set("gap", v)} />
            <Choice label="Posisi lencana" value={m.layout} onChange={(v) => set("layout", v)} options={[["row", "Kiri"], ["row-reverse", "Kanan"], ["column", "Atas"]]} />
            <Choice label="Rata tulisan" value={m.align} onChange={(v) => set("align", v)} options={[["left", "Kiri"], ["center", "Tengah"], ["right", "Kanan"]]} />
            <Choice label="Urutan" value={m.order} onChange={(v) => set("order", v)} options={[["name", "Nama dulu"], ["amount", "Nominal dulu"]]} />
            <Pick label="Font utama" value={m.font} options={FONT_OPTIONS} onChange={(v) => set("font", v)} fontPreview />
          </Section>

          {mode === "media" && (
            <Section icon={Clapperboard} title="Video media share" open>
              <Choice label="Letak video" value={m.media.pos} onChange={(v) => set("media.pos", v)} options={[["top", "Di atas"], ["bottom", "Di bawah"]]} />
              <Slider label="Tinggi video" value={m.media.size} min={20} max={90} suffix="% kartu" onChange={(v) => set("media.size", v)} />
              <Slider label="Sudut bulat" value={m.media.radius} min={0} max={200} onChange={(v) => set("media.radius", v)} />
              <Slider label="Tebal bingkai" value={m.media.borderW} min={0} max={30} onChange={(v) => set("media.borderW", v)} />
              {m.media.borderW > 0 && <Color label="Warna bingkai" value={m.media.borderColor} onChange={(v) => set("media.borderColor", v)} />}
            </Section>
          )}

          <Section icon={Square} title="Gaya kartu">
            <Choice label="Latar" value={card.bg} onChange={(v) => set("card.bg", v)} options={[["none", "Tanpa"], ["solid", "Satu warna"], ["gradient", "Gradasi"]]} />
            {card.bg !== "none" && (
              <>
                <Color label={card.bg === "gradient" ? "Warna awal" : "Warna latar"} value={card.color1} onChange={(v) => set("card.color1", v)} />
                {card.bg === "gradient" && (
                  <>
                    <Color label="Warna akhir" value={card.color2} onChange={(v) => set("card.color2", v)} />
                    <Slider label="Arah gradasi" value={card.angle} min={0} max={360} suffix="°" onChange={(v) => set("card.angle", v)} />
                  </>
                )}
                <Slider label="Kepekatan latar" value={card.opacity} min={0} max={100} suffix="%" onChange={(v) => set("card.opacity", v)} />
                <Check label="Efek kilap (gaya game)" checked={card.gloss} onChange={(v) => set("card.gloss", v)} />
              </>
            )}
            <Slider label="Tebal garis tepi" value={card.borderW} min={0} max={30} onChange={(v) => set("card.borderW", v)} />
            {card.borderW > 0 && <Color label="Warna garis tepi" value={card.borderColor} onChange={(v) => set("card.borderColor", v)} />}
            <Slider label="Sudut bulat" value={card.radius} min={0} max={400} onChange={(v) => set("card.radius", v)} />
            <Choice label="Bayangan" value={card.shadow} onChange={(v) => set("card.shadow", v)} options={[["none", "Tanpa"], ["soft", "Lembut"], ["hard", "Tebal"], ["glow", "Menyala"]]} />
            {card.shadow !== "none" && <Color label="Warna bayangan" value={card.shadowColor} onChange={(v) => set("card.shadowColor", v)} />}
          </Section>

          <Section icon={Tag} title="Lencana (ikon)">
            <Check label="Tampilkan lencana" checked={m.badge.show} onChange={(v) => set("badge.show", v)} />
            {m.badge.show && (
              <>
                <Choice label="Isi lencana" value={m.badge.kind} onChange={(v) => set("badge.kind", v)} options={[["text", "Teks / emoji"], ["image", "Gambar"]]} />
                {m.badge.kind === "text" ? (
                  <>
                    <label>
                      <span className="ds-label">Teks atau emoji</span>
                      <input value={m.badge.text} maxLength={8} onChange={(e) => set("badge.text", e.target.value)} />
                    </label>
                    <Slider label="Ukuran teks" value={m.badge.textSize} min={8} max={300} onChange={(v) => set("badge.textSize", v)} />
                    <Color label="Warna teks" value={m.badge.textColor} onChange={(v) => set("badge.textColor", v)} />
                  </>
                ) : (
                  <>
                    <Button size="sm" onClick={() => setPicking(!picking)}>{picking ? "Tutup" : m.badge.assetId ? "Ganti gambar" : "Pilih gambar"}</Button>
                    {picking && (
                      <div className="picker">
                        <AssetLibrary selected={m.badge.assetId} onPick={(id) => {
                          set("badge.assetId", id);
                          setPicking(false);
                        }} />
                      </div>
                    )}
                  </>
                )}
                <Slider label="Ukuran lencana" value={m.badge.size} min={20} max={500} onChange={(v) => set("badge.size", v)} />
                <Choice label="Bentuk" value={m.badge.shape} onChange={(v) => set("badge.shape", v)} options={[["circle", "Bulat"], ["rounded", "Kotak bulat"], ["square", "Kotak"]]} />
                <Choice label="Latar lencana" value={m.badge.fill} onChange={(v) => set("badge.fill", v)} options={[["none", "Tanpa"], ["solid", "Satu warna"], ["gradient", "Gradasi"]]} />
                {m.badge.fill !== "none" && <Color label={m.badge.fill === "gradient" ? "Warna tengah" : "Warna latar"} value={m.badge.color1} onChange={(v) => set("badge.color1", v)} />}
                {m.badge.fill === "gradient" && <Color label="Warna pinggir" value={m.badge.color2} onChange={(v) => set("badge.color2", v)} />}
                <Slider label="Tebal garis" value={m.badge.borderW} min={0} max={30} onChange={(v) => set("badge.borderW", v)} />
                {m.badge.borderW > 0 && <Color label="Warna garis" value={m.badge.borderColor} onChange={(v) => set("badge.borderColor", v)} />}
                <Check label="Bergoyang" checked={m.badge.wiggle} onChange={(v) => set("badge.wiggle", v)} />
              </>
            )}
          </Section>

          <Section icon={User} title="Nama pengirim">
            <TextElement el={m.name} set={sub("name")} hint="Contoh: “{nama} baru saja donasi”." />
          </Section>
          <Section icon={Coins} title="Nominal">
            <TextElement el={m.amount} set={sub("amount")} hint="{nominal} jadi “Rp50.000”, {angka} jadi “50.000”." />
          </Section>
          <Section icon={MessageCircle} title="Pesan">
            <TextElement el={m.message} set={sub("message")} hint="Kalau donatur tidak menulis pesan, bagian ini otomatis disembunyikan." />
          </Section>

          <Section icon={Sparkles} title="Animasi">
            <Pick label="Saat muncul" value={m.anim.in} options={ANIM_IN} onChange={(v) => { set("anim.in", v); replay(); }} />
            <Pick label="Saat hilang" value={m.anim.out} options={ANIM_OUT} onChange={(v) => set("anim.out", v)} />
            <div className="row">
              <Button size="sm" onClick={replay}><Play size={14} aria-hidden /> Lihat animasi muncul</Button>
              <Button variant="secondary" size="sm" onClick={playOut}>Lihat animasi hilang</Button>
            </div>
          </Section>
        </div>

        <div className="ds-preview-col">
          <div className="ds-preview-card">
            <div className="ds-preview-head">
              <b>Pratinjau · {mode === "text" ? "Teks biasa" : "Dengan media share"}</b>
              <div className="segmented ds-bg">
                {[["check", "Kotak"], ["dark", "Gelap"], ["light", "Terang"]].map(([v, l]) => (
                  <button key={v} type="button" className={bg === v ? "on" : ""} onClick={() => setBg(v)}>{l}</button>
                ))}
              </div>
            </div>
            <div ref={previewRef} className={"ds-stage bg-" + bg} style={{ height: previewH + 32 }}>
              <div style={{ width: previewW - 32, height: previewH }}>
                <FittedDonation key={`${mode}-${play.key}`} width={previewW - 32} height={previewH} mode={m} ev={ev} leaving={play.leaving}
                  media={mode === "media" ? <MediaPlaceholder /> : null} />
              </div>
            </div>
            <p className="ds-hint">Ukuran asli {m.w} × {m.h} px. <Button variant="link" onClick={replay}>Putar ulang</Button></p>

            <div className="ds-sample">
              <b>Contoh donasi</b>
              <div className="ds-sample-grid">
                <label>Nama<input value={sample.name} maxLength={40} onChange={(e) => setSample({ ...sample, name: e.target.value })} /></label>
                <label>Nominal<input inputMode="numeric" value={sample.amount} onChange={(e) => setSample({ ...sample, amount: e.target.value.replace(/\D/g, "").slice(0, 9) })} /></label>
              </div>
              <label>Pesan<input value={sample.message} maxLength={200} onChange={(e) => setSample({ ...sample, message: e.target.value })} /></label>
              {mode === "media" && (
                <label>Link YouTube untuk tes (kosongkan untuk video contoh)<input value={testLink} placeholder="https://www.youtube.com/watch?v=…" onChange={(e) => setTestLink(e.target.value)} /></label>
              )}
              <Button variant="secondary" onClick={test} title="Muncul di semua overlay kamu yang sedang terbuka">Tes di overlay</Button>
              <p className="ds-hint">Tes memakai gaya yang sudah disimpan. Di widget Donasi pada editor overlay, pilih gaya mana yang dipakai.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
