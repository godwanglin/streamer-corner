import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronsUp, CloudCheck, ListMusic, LoaderCircle, Music2, Pause, Play, Plus, SkipForward, Trash2, X } from "lucide-react";
import { api } from "../api.js";
import { coverOf, isSpotify } from "../overlay/youtube.js";

function Range({ label, value, min, max, step = 1, suffix, onChange }) {
  return (
    <label className="tts-range">
      <span>{label} <b>{value}{suffix}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

const mmss = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const minutes = (sec) => (sec % 60 ? mmss(sec) : `${sec / 60} menit`);

function Song({ s, children }) {
  return (
    <li className="mq-row">
      <img src={coverOf(s)} alt="" loading="lazy" className={isSpotify(s) ? "square" : ""} />
      <span className="mq-text">
        <b>{s.title}{isSpotify(s) && <span className="spot-badge">Spotify</span>}</b>
        <em>{s.channel} · {mmss(s.duration)} · req {s.by}</em>
      </span>
      {children}
    </li>
  );
}

// Song requests: settings (saved by themselves, like the overlay editor) and the live queue.
export default function MusicPanel() {
  const [data, setData] = useState(null);
  const [set, setSet] = useState(null);
  const [save, setSave] = useState("saved"); // saved | saving | error
  const [msg, setMsg] = useState({ text: "", ok: true });
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  const savedKey = useRef("");
  const got = useRef(Date.now());
  const [, tick] = useState(0);

  const take = useCallback((r, withSettings) => {
    got.current = Date.now();
    setData(r);
    if (withSettings) {
      setSet(r.settings);
      savedKey.current = JSON.stringify(r.settings);
    }
  }, []);

  useEffect(() => {
    api("/api/streamer/music").then((r) => take(r, true)).catch((e) => setMsg({ text: e.message, ok: false }));
  }, [take]);

  // the queue changes from the chat: refresh it every few seconds
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden) return;
      api("/api/streamer/music").then((r) => take(r, false)).catch(() => {});
    }, 3000);
    const t2 = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      clearInterval(t);
      clearInterval(t2);
    };
  }, [take]);

  // autosave a moment after the last change
  useEffect(() => {
    if (!set || JSON.stringify(set) === savedKey.current) return undefined;
    setSave("saving");
    const t = setTimeout(async () => {
      try {
        const r = await api("/api/streamer/music", { method: "PUT", body: set });
        savedKey.current = JSON.stringify(set);
        take(r, false);
        setSave("saved");
      } catch (e) {
        setSave("error");
        setMsg({ text: e.message, ok: false });
      }
    }, 700);
    return () => clearTimeout(t);
  }, [set, take]);

  const patch = (p) => setSet((s) => ({ ...s, ...p }));

  const control = async (action, id = "") => {
    setBusy(action + id);
    try {
      take(await api("/api/streamer/music/control", { method: "POST", body: { action, id } }), false);
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy("");
    }
  };

  const add = async (e) => {
    e.preventDefault();
    if (!query.trim()) return;
    setBusy("add");
    setMsg({ text: "", ok: true });
    try {
      const r = await api("/api/streamer/music/request", { method: "POST", body: { query } });
      take(r, false);
      setQuery("");
      setMsg({ text: `Ditambahkan: ${r.added.title}`, ok: true });
    } catch (err) {
      setMsg({ text: err.message, ok: false });
    } finally {
      setBusy("");
    }
  };

  if (!data || !set) {
    return <section className="panel"><h2><Music2 size={18} aria-hidden /> Request lagu</h2>{msg.text ? <p className="note">{msg.text}</p> : <p className="dim">Memuat…</p>}</section>;
  }

  const st = data.state;
  const cur = st.current;
  const pos = cur ? Math.min(cur.duration, (st.elapsed + (st.paused ? 0 : Date.now() - got.current)) / 1000) : 0;

  return (
    <>
      <section className="panel">
        <div className="mq-head">
          <h2><Music2 size={18} aria-hidden /> Request lagu</h2>
          <span className={"autosave " + (save === "error" ? "err" : save === "saving" ? "busy" : "ok")}>
            {save === "saving" ? <><LoaderCircle size={16} className="spin" aria-hidden /> Menyimpan…</>
              : save === "error" ? <>Gagal menyimpan</>
              : <><CloudCheck size={16} aria-hidden /> Tersimpan otomatis</>}
          </span>
        </div>
        {!data.ready && <p className="note">yt-dlp belum terpasang di server, jadi lagu belum bisa dicari.</p>}
        {!data.liveReady && <p className="note">Pembaca live TikTok belum siap di server, jadi komentar belum terbaca.</p>}
        {set.enabled && <p className="hint">Lagu diputar di mini player panel ini (bisa digeser dan diciutkan jadi chip), jadi biarkan tab panel tetap terbuka selama live dan pastikan audio desktop ikut masuk ke stream. Widget “Musik (request)” di overlay hanya menampilkan judul, durasi, dan antreannya.</p>}

        <div className="tts-grid">
          <div className="tts-col">
            <label className="tts-switch">
              <input type="checkbox" checked={set.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
              <span>
                <b>Terima request lagu dari komentar</b>
                <em>Penonton ketik <code>!play judul - artis</code> atau <code>!req …</code>, boleh juga link YouTube atau link lagu Spotify. <code>!batal</code> menarik request terakhirnya. Kamu sendiri bisa ketik <code>!skip</code>.</em>
              </span>
            </label>
            <Range label="Durasi lagu maksimal" value={set.maxDuration} min={60} max={1200} step={30} suffix="" onChange={(v) => patch({ maxDuration: v })} />
            <p className="dim tts-hint">Sekarang: {minutes(set.maxDuration)}. Video yang lebih panjang ditolak.</p>
            <Range label="Antrean maksimal" value={set.queueMax} min={1} max={50} suffix=" lagu" onChange={(v) => patch({ queueMax: v })} />
            <Range label="Lagu per penonton di antrean" value={set.perUser} min={1} max={10} suffix=" lagu" onChange={(v) => patch({ perUser: v })} />
            <Range label="Jeda request per penonton" value={set.cooldown} min={0} max={600} step={10} suffix=" detik" onChange={(v) => patch({ cooldown: v })} />
          </div>
          <div className="tts-col">
            <Range label="Volume musik" value={set.volume} min={0} max={100} suffix="%" onChange={(v) => patch({ volume: v })} />
            <label className="toggle">
              <input type="checkbox" checked={set.duck} onChange={(e) => patch({ duck: e.target.checked })} />
              <span>Kecilkan musik saat donasi dibacakan atau media share diputar</span>
            </label>
            <label className="toggle">
              <input type="checkbox" checked={set.links} onChange={(e) => patch({ links: e.target.checked })} />
              <span>Terima link YouTube</span>
            </label>
            <label className="toggle">
              <input type="checkbox" checked={set.spotify} onChange={(e) => patch({ spotify: e.target.checked })} />
              <span>Terima link lagu Spotify</span>
            </label>
            <p className="dim tts-hint">Link Spotify dibaca judul dan artisnya, lalu diputar dari YouTube. Audio Spotify sendiri tidak bisa diputar di overlay.</p>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="mq-head">
          <h2><ListMusic size={18} aria-hidden /> Antrean <span className="count">{st.queue.length}</span></h2>
          <div className="row">
            {cur && (st.paused
              ? <button type="button" className="small" onClick={() => control("resume")}><Play size={15} aria-hidden /> Lanjut</button>
              : <button type="button" className="small ghost" onClick={() => control("pause")}><Pause size={15} aria-hidden /> Jeda</button>)}
            {!cur && st.queue.length > 0 && <button type="button" className="small" onClick={() => control("resume")}><Play size={15} aria-hidden /> Putar</button>}
            <button type="button" className="small ghost" disabled={!cur} onClick={() => control("skip")}><SkipForward size={15} aria-hidden /> Skip</button>
            <button type="button" className="small ghost" disabled={!st.queue.length} onClick={() => window.confirm("Kosongkan seluruh antrean?") && control("clear")}><Trash2 size={15} aria-hidden /> Kosongkan</button>
          </div>
        </div>

        {cur ? (
          <div className="mq-now">
            <span className={"mq-cover" + (st.paused ? "" : " playing") + (isSpotify(cur) ? " spot" : "")} style={isSpotify(cur) && cur.tint ? { "--tint": cur.tint } : undefined}>
              <img src={coverOf(cur, true)} alt="" />
              <span className="mq-eq" aria-hidden><i /><i /><i /><i /><i /></span>
            </span>
            <div className="mq-now-info">
              <span className="field-label">{st.paused ? "Dijeda" : "Sedang diputar"}</span>
              <b>{cur.title}{isSpotify(cur) && <span className="spot-badge">Spotify</span>}</b>
              <em>{cur.channel} · req {cur.by}</em>
              <div className="mq-bar"><i style={{ width: `${(pos / cur.duration) * 100}%` }} /></div>
              <span className="dim">{mmss(pos)} / {mmss(cur.duration)}</span>
            </div>
          </div>
        ) : (
          <p className="dim">Belum ada lagu yang diputar.</p>
        )}

        <form className="mq-add" onSubmit={add}>
          <input value={query} maxLength={200} placeholder="Tambah lagu: judul - artis, link YouTube, atau link Spotify" onChange={(e) => setQuery(e.target.value)} />
          <button type="submit" disabled={busy === "add" || !query.trim()}>
            {busy === "add" ? <><LoaderCircle size={16} className="spin" aria-hidden /> Mencari…</> : <><Plus size={16} aria-hidden /> Tambah</>}
          </button>
        </form>
        {msg.text && <p className={msg.ok ? "ok-text" : "note"}>{msg.text}</p>}

        {st.queue.length > 0 && (
          <ol className="mq-list">
            {st.queue.map((s, i) => (
              <Song key={s.id} s={s}>
                {i > 0 && <button type="button" className="icon-btn" title="Putar berikutnya" aria-label="Putar berikutnya" onClick={() => control("top", s.id)}><ChevronsUp size={16} /></button>}
                <button type="button" className="icon-btn" title="Hapus" aria-label={`Hapus ${s.title}`} onClick={() => control("remove", s.id)}><X size={16} /></button>
              </Song>
            ))}
          </ol>
        )}

        {st.history?.length > 0 && (
          <details className="mq-history">
            <summary>Baru saja diputar ({st.history.length})</summary>
            <ol className="mq-list">{st.history.map((s) => <Song key={s.id} s={s} />)}</ol>
          </details>
        )}
      </section>
    </>
  );
}
