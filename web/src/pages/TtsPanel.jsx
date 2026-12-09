import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { Check, Headphones, Mic, ShieldBan, Volume2, X, Play, Square } from "lucide-react";
import { api } from "../api.js";

const LANGS = [["id", "Indonesia"], ["en", "Inggris"], ["", "Semua bahasa"]];
const SORTS = [["score", "Populer"], ["task_count", "Paling dipakai"], ["created_at", "Terbaru"]];
const CHIPS = [["{nama}", "nama"], ["{nominal}", "nominal"], ["{pesan}", "pesan"]];
const EXPRESSIONS = {
  elevenlabs: ["[excited]", "[happy]", "[laughs]", "[whispers]", "[surprised]", "[sighs]"],
  fish: ["[excited]", "[happy]", "[laughing]", "[whispering]", "[surprised]", "[proud]"],
};
const PROVIDER = { elevenlabs: "ElevenLabs", fish: "Fish Audio" };
const GENDERS = [["", "Semua"], ["female", "Wanita"], ["male", "Pria"]];
const fmt = (n) => Number(n || 0).toLocaleString("id-ID");

// One shared player for voice samples and previews, so only one thing speaks at a time.
function usePlayer() {
  const ref = useRef(null);
  const [playing, setPlaying] = useState("");
  const stop = () => {
    if (ref.current) {
      ref.current.onended = ref.current.onerror = null;
      ref.current.pause();
      ref.current = null;
    }
    setPlaying("");
  };
  const play = (key, src, volume = 1, rate = 1) => {
    if (playing === key) {
      stop();
      return;
    }
    stop();
    const a = new Audio(src);
    a.volume = volume;
    a.playbackRate = rate;
    a.onended = a.onerror = () => {
      if (ref.current === a) {
        ref.current = null;
        setPlaying("");
      }
    };
    ref.current = a;
    setPlaying(key);
    a.play().catch(() => setPlaying(""));
  };
  useEffect(() => stop, []);
  return { playing, play, stop };
}

function VoicePicker({ provider, current, onPick, onClose }) {
  const eleven = provider === "elevenlabs";
  const [source, setSource] = useState("library");
  const [gender, setGender] = useState("");
  const [q, setQ] = useState("");
  const [lang, setLang] = useState("id");
  const [sort, setSort] = useState("score");
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const player = usePlayer();

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const reqId = useRef(0);
  const fetchPage = async (p, replace) => {
    const id = ++reqId.current; // a slower, older search must not overwrite a newer one
    setBusy(true);
    setErr("");
    try {
      const params = new URLSearchParams({ q: q.trim(), lang, sort, gender, source, page: String(p) });
      const r = await api(`/api/streamer/tts/voices?${params}`);
      if (id !== reqId.current) return;
      setItems((old) => (replace ? r.items : [...old, ...r.items]));
      setPage(p);
      setMore(Boolean(r.hasMore));
    } catch (e) {
      if (id === reqId.current) setErr(e.message);
    } finally {
      if (id === reqId.current) setBusy(false);
    }
  };

  // new search 400 ms after the last keystroke or filter change
  useEffect(() => {
    const t = setTimeout(() => fetchPage(1, true), 400);
    return () => clearTimeout(t);
  }, [q, lang, sort, gender, source]); // eslint-disable-line react-hooks/exhaustive-deps

  return createPortal(
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="vp-modal" role="dialog" aria-modal="true" aria-labelledby="vp-title">
        <div className="modal-head">
          <h2 id="vp-title">Pilih suara TTS</h2>
          <button type="button" className="icon-plain" aria-label="Tutup" onClick={onClose}><X size={18} /></button>
        </div>
        {eleven && (
          <div className="segmented vp-source">
            {[["library", "Voice Library"], ["mine", "Suara saya"]].map(([v, l]) => (
              <button key={v} type="button" className={source === v ? "on" : ""} onClick={() => setSource(v)}>{l}</button>
            ))}
          </div>
        )}
        <div className="vp-filters">
          <input autoFocus value={q} placeholder={eleven ? "Cari suara, misal: narrator, energetic, deep, anime…" : "Cari suara, misal: cewek, narator, anime, berita…"} onChange={(e) => setQ(e.target.value)} />
          {source === "library" && (
          <>
          {eleven && (
            <div className="segmented">
              {GENDERS.map(([v, l]) => <button key={v} type="button" className={gender === v ? "on" : ""} onClick={() => setGender(v)}>{l}</button>)}
            </div>
          )}
          <div className="segmented">
            {LANGS.map(([v, l]) => <button key={v} type="button" className={lang === v ? "on" : ""} onClick={() => setLang(v)}>{l}</button>)}
          </div>
          <div className="segmented">
            {SORTS.map(([v, l]) => <button key={v} type="button" className={sort === v ? "on" : ""} onClick={() => setSort(v)}>{l}</button>)}
          </div>
          </>
          )}
        </div>
        {err && <p className="note">{err}</p>}
        <div className="vp-grid">
          {items.map((v) => (
            <div key={v.id} className={"vp-card" + (current === v.id ? " on" : "")}>
              <div className="vp-top">
                {v.cover ? <img src={v.cover} alt="" loading="lazy" /> : <span className="vp-noimg">{(v.title || "?").slice(0, 1)}</span>}
                <div className="vp-info">
                  <strong title={v.title}>{v.title}</strong>
                  {v.author && <span>{eleven ? v.author : `oleh ${v.author}`}</span>}
                  <span>{v.uses ? `${fmt(v.uses)}× dipakai · ` : ""}{(v.languages || []).slice(0, 4).join(", ") || "-"}</span>
                </div>
              </div>
              {v.traits?.length > 0 && <div className="vp-traits">{v.traits.map((t) => <span key={t}>{t}</span>)}</div>}
              {v.desc && <p className="vp-desc">{v.desc}</p>}
              <div className="row">
                <button type="button" className="small ghost" disabled={!v.sample} onClick={() => player.play(v.id, v.sample)}>
                  {player.playing === v.id ? <><Square size={13} aria-hidden /> Stop</> : <><Play size={14} aria-hidden /> Contoh</>}
                </button>
                <button type="button" className="small" onClick={() => onPick(v)}>{current === v.id ? <><Check size={14} aria-hidden /> Dipilih</> : "Pilih"}</button>
              </div>
            </div>
          ))}
        </div>
        {!busy && items.length === 0 && !err && <p className="vp-empty">Tidak ada suara yang cocok. Coba kata lain atau pilih "Semua bahasa".</p>}
        <div className="vp-foot">
          {busy ? <span className="vp-empty">Mencari…</span> : more && <button type="button" className="ghost" onClick={() => fetchPage(page + 1, false)}>Muat lebih banyak</button>}
          <span className="vp-credit">Suara dari {PROVIDER[provider]}. Pilih suara yang boleh dipakai untuk siaran.</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Range({ label, value, min, max, step = 1, suffix, onChange }) {
  return (
    <label className="tts-range">
      <span>{label} <b>{value}{suffix}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

export default function TtsPanel() {
  const [data, setData] = useState(null);
  const [set, setSet] = useState(null);
  const [savedKey, setSavedKey] = useState("");
  const [words, setWords] = useState("");
  const [picking, setPicking] = useState(false);
  const [heard, setHeard] = useState("");
  const [msg, setMsg] = useState({ text: "", ok: true });
  const [busy, setBusy] = useState("");
  const tplRef = useRef(null);
  const player = usePlayer();

  const apply = (r) => {
    setData(r);
    setSet(r.settings);
    setWords((r.settings.badWords || []).join(", "));
    setSavedKey(JSON.stringify(r.settings));
  };
  useEffect(() => {
    api("/api/streamer/tts").then(apply).catch((e) => setMsg({ text: e.message, ok: false }));
  }, []);

  if (!set) return <section className="panel"><h2><Volume2 size={18} aria-hidden /> TTS donasi</h2>{msg.text ? <p className="note">{msg.text}</p> : <p className="dim">Memuat…</p>}</section>;

  const patch = (p) => setSet((s) => ({ ...s, ...p }));
  const voiceOk = Boolean(set.voiceId) && (set.voiceProvider || "fish") === data.provider;
  const [speedMin, speedMax] = data.provider === "fish" ? [50, 150] : [70, 120];
  // the server accepts both spellings; show only the ones the service in use understands
  const otherSpelling = data.provider === "fish" ? ["laughs", "chuckles", "giggles", "sighs", "whispers"] : ["laughing", "chuckling", "giggling", "sighing", "whispering"];
  const donorTags = (data.safeTags || []).filter((t) => !otherSpelling.includes(t));
  const parsedWords = words.split(/[,\n]/).map((w) => w.trim().toLowerCase()).filter(Boolean);
  const dirty = JSON.stringify({ ...set, badWords: parsedWords }) !== savedKey;

  const insert = (token) => {
    const el = tplRef.current;
    const v = set.template;
    const at = el?.selectionStart ?? v.length;
    const end = el?.selectionEnd ?? at;
    patch({ template: (v.slice(0, at) + token + v.slice(end)).slice(0, 120) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };

  const save = async (override) => {
    setBusy("save");
    try {
      const r = await api("/api/streamer/tts", { method: "PUT", body: { ...set, ...override, badWords: parsedWords } });
      apply(r);
      setMsg({ text: "Tersimpan. Donasi berikutnya langsung dibacakan dengan pengaturan ini.", ok: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy("");
    }
  };

  const listen = async () => {
    if (!set.voiceId) {
      setMsg({ text: "Pilih suara dulu.", ok: false });
      return;
    }
    setBusy("listen");
    try {
      const r = await api("/api/streamer/tts/preview", { method: "POST", body: { ...set, enabled: false, badWords: parsedWords } });
      setHeard(r.text);
      player.play("preview", r.url, set.volume / 100);
      setMsg({ text: "", ok: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="panel">
      <h2><Volume2 size={18} aria-hidden /> TTS donasi</h2>
      {!data.available && <p className="note">TTS belum aktif di server: {data.provider === "fish" ? "FISH_AUDIO_APIKEY" : "ELEVENLABS_API_KEY"} di .env masih kosong.</p>}
      <div className="tts-grid">
        <div className="tts-col">
          <label className="tts-switch">
            <input type="checkbox" checked={set.enabled} disabled={!data.available} onChange={(e) => patch({ enabled: e.target.checked })} />
            <span>
              <b>Bacakan donasi dengan suara</b>
              <em>Nama, nominal, dan pesan dibacakan saat notifikasi donasi muncul.</em>
            </span>
          </label>

          <div className="tts-voice">
            {voiceOk && set.voiceCover ? <img src={set.voiceCover} alt="" /> : <span className="vp-noimg"><Mic size={24} aria-hidden /></span>}
            <div>
              <span className="field-label">Suara · {PROVIDER[data.provider]}</span>
              <b>{voiceOk ? set.voiceName || "Suara pilihan" : "Belum dipilih"}</b>
              {!voiceOk && set.voiceId && <em className="tts-old">Suara lama dari layanan lain, pilih lagi.</em>}
            </div>
            <button type="button" className="small" disabled={!data.available} onClick={() => setPicking(true)}>{voiceOk ? "Ganti suara" : "Pilih suara"}</button>
          </div>

          <div className="tts-tpl">
            <label>
              Yang dibacakan
              <input ref={tplRef} value={set.template} maxLength={120} onChange={(e) => patch({ template: e.target.value })} />
            </label>
            <div className="ds-chips">
              <span>Sisipkan:</span>
              {CHIPS.map(([t, l]) => <button key={t} type="button" className="ds-chip" onClick={() => insert(t)}>{l}</button>)}
            </div>
            {data.tags && <div className="ds-chips">
              <span>Ekspresi:</span>
              {(EXPRESSIONS[data.provider] || EXPRESSIONS.elevenlabs).map((t) => <button key={t} type="button" className="ds-chip tag" onClick={() => insert(t + " ")}>{t}</button>)}
            </div>}
            <p className="dim tts-hint">Semua angka dibaca dalam bahasa Indonesia: 10000 jadi “sepuluh ribu”, Rp50.000 jadi “lima puluh ribu rupiah”.{data.tags ? " Ekspresi seperti [excited] membuat suaranya lebih hidup; taruh sebelum kalimat yang mau diberi ekspresi." : " Tulisan dalam kurung siku seperti [excited] tidak dibacakan."} Link di pesan otomatis dilewati.</p>
          </div>

          <div className="tts-nums">
            <label>
              Nominal minimum
              <span className="prefixed"><span>Rp</span>
                <input inputMode="numeric" value={set.minAmount} onChange={(e) => patch({ minAmount: Number(e.target.value.replace(/\D/g, "").slice(0, 9)) || 0 })} />
              </span>
            </label>
            <label>
              Panjang maksimal
              <span className="prefixed suffix">
                <input inputMode="numeric" value={set.maxChars} onChange={(e) => patch({ maxChars: Number(e.target.value.replace(/\D/g, "").slice(0, 3)) || 0 })}
                  onBlur={() => patch({ maxChars: Math.min(300, Math.max(20, set.maxChars)) })} />
                <span>huruf</span>
              </span>
            </label>
          </div>
          <Range label="Volume" value={set.volume} min={0} max={100} suffix="%" onChange={(v) => patch({ volume: v })} />
          <Range label="Kecepatan bicara" value={Math.min(speedMax, Math.max(speedMin, set.speed))} min={speedMin} max={speedMax} step={5} suffix="%" onChange={(v) => patch({ speed: v })} />
          <p className="dim tts-hint tts-speed-hint">100% = normal, di bawahnya lebih pelan. Disarankan 80–90% supaya jelas didengar penonton.</p>
          {data.tags && (
            <>
              <label className="toggle">
                <input type="checkbox" checked={set.allowTags} onChange={(e) => patch({ allowTags: e.target.checked })} />
                <span>Izinkan penonton memakai ekspresi di pesan, misal “{data.provider === "fish" ? "[laughing]" : "[laughs]"} mantap bang”</span>
              </label>
              {set.allowTags && (
                <p className="dim tts-hint">Hanya ekspresi aman yang dipakai (maks 3 per pesan): {donorTags.map((t) => `[${t}]`).join(" ")}. Ekspresi lain seperti [screaming] dibuang.</p>
              )}
            </>
          )}
          <label className="toggle">
            <input type="checkbox" checked={set.readMedia} onChange={(e) => patch({ readMedia: e.target.checked })} />
            <span>Bacakan juga donasi media share (suara dulu, lalu videonya diputar)</span>
          </label>
        </div>

        <div className="tts-col">
          <div className="tts-box">
            <b><ShieldBan size={16} aria-hidden /> Saring kata kasar</b>
            <label className="toggle">
              <input type="checkbox" checked={set.defaultFilter} onChange={(e) => patch({ defaultFilter: e.target.checked })} />
              <span>Pakai daftar bawaan ({data.defaultBadWords.length} kata)</span>
            </label>
            <details className="tts-words">
              <summary>Lihat daftar bawaan</summary>
              <p>{data.defaultBadWords.join(", ")}</p>
            </details>
            <label>
              Kata tambahan (pisahkan dengan koma)
              <textarea rows={3} value={words} placeholder="contoh: nama_mantan, spam, kata_lain" onChange={(e) => setWords(e.target.value)} />
            </label>
            <p className="dim tts-hint">Kata yang disaring tidak dibacakan. Tulisannya tetap tampil di kartu donasi.</p>
          </div>

          <div className="tts-box">
            <b><Headphones size={16} aria-hidden /> Coba dengarkan</b>
            <p className="dim tts-hint">Membacakan format bacaan kamu dengan contoh donasi: <b>budi</b>, <b>Rp50.000</b>, pesan “Semangat terus streamingnya bang!”. Memakai suara, kecepatan, volume, dan filter di panel ini, walau belum disimpan.</p>
            <div className="row">
              <button type="button" onClick={player.playing === "preview" ? player.stop : listen} disabled={busy === "listen" || !data.available}>
                {busy === "listen" ? "Membuat suara…" : player.playing === "preview" ? <><Square size={13} aria-hidden /> Stop</> : <><Play size={14} aria-hidden /> Dengarkan</>}
              </button>
            </div>
            {heard && <p className="tts-heard">“{heard}”</p>}
          </div>
        </div>
      </div>

      <div className="row tts-save">
        <button onClick={() => save()} disabled={busy === "save" || !dirty}>{busy === "save" ? "Menyimpan…" : dirty ? "Simpan" : "Tersimpan"}</button>
        {msg.text && <span className={msg.ok ? "ok-text" : "note"}>{msg.text}</span>}
      </div>

      {picking && (
        <VoicePicker
          provider={data.provider}
          current={voiceOk ? set.voiceId : ""}
          onClose={() => setPicking(false)}
          onPick={(v) => {
            patch({ voiceId: v.id, voiceName: v.title.slice(0, 60), voiceCover: v.cover || "", voiceOwner: v.owner || "", voiceProvider: v.provider || data.provider });
            setPicking(false);
            setMsg({ text: `Suara “${v.title}” dipilih. Jangan lupa Simpan.`, ok: true });
          }}
        />
      )}
    </section>
  );
}
