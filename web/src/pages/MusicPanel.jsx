import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronsUp, ListMusic, ListOrdered, LoaderCircle, Music2, Pause, Play, Plus, Shuffle, SkipForward, Terminal, Trash2, Volume2, X } from "lucide-react";
import { api } from "../api.js";
import { coverOf, isSpotify } from "../overlay/youtube.js";
import { AutoSaved, Checklist, Group, Hero, Note, Slider, Switch, duration } from "../components/SettingsKit.jsx";
import { Button } from "../components/Button.jsx";

const mmss = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function Song({ s, children }) {
  return (
    <li className="mq-row">
      <img src={coverOf(s)} alt="" loading="lazy" className={isSpotify(s) ? "square" : ""} />
      <span className="mq-text">
        <b>{s.title}{isSpotify(s) && <span className="spot-badge">Spotify</span>}</b>
        <em>{s.channel} · {mmss(s.duration)} · {s.auto ? "rekomendasi otomatis" : `req ${s.by}`}</em>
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
    <div className="sk">
      <Hero icon={Music2} title="Request lagu dari komentar"
        desc="Penonton bisa minta lagu lewat komentar. Lagunya diputar di mini player panel ini, dan widget Musik di overlay menampilkan judul serta antreannya."
        checked={set.enabled} onChange={(v) => patch({ enabled: v })}>
        <AutoSaved state={save} />
      </Hero>

      <Checklist items={[
        { ok: data.ready, warn: !data.ready, text: data.ready ? "Pencari lagu siap" : "Pencari lagu (yt-dlp) belum terpasang di server" },
        { ok: data.liveReady, warn: !data.liveReady, text: data.liveReady ? "Pembaca komentar TikTok siap" : "Pembaca komentar TikTok belum siap" },
        set.enabled && { ok: true, text: "Diputar di mini player panel" },
      ]} />

      <Group icon={ListMusic} title={<>Sedang diputar & antrean <span className="count">{st.queue.length}</span></>} desc="Atur lagu yang sedang jalan, tambah lagu sendiri, atau hapus request.">
        <div className="sk-actions">
          {cur && (st.paused
            ? <Button size="sm" onClick={() => control("resume")}><Play size={15} aria-hidden /> Lanjut</Button>
            : <Button variant="secondary" size="sm" onClick={() => control("pause")}><Pause size={15} aria-hidden /> Jeda</Button>)}
          {!cur && st.queue.length > 0 && <Button size="sm" onClick={() => control("resume")}><Play size={15} aria-hidden /> Putar</Button>}
          <Button variant="secondary" size="sm" disabled={!cur} onClick={() => control("skip")}><SkipForward size={15} aria-hidden /> Lewati lagu</Button>
          <Button variant="secondary" size="sm" disabled={!st.queue.length} onClick={() => window.confirm("Kosongkan seluruh antrean?") && control("clear")}><Trash2 size={15} aria-hidden /> Kosongkan antrean</Button>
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
              <em>{cur.channel} · {cur.auto ? "rekomendasi otomatis" : `diminta ${cur.by}`}</em>
              <div className="mq-bar"><i style={{ width: `${(pos / cur.duration) * 100}%` }} /></div>
              <span className="dim">{mmss(pos)} / {mmss(cur.duration)}</span>
            </div>
          </div>
        ) : (
          <p className="dim">Belum ada lagu yang diputar.</p>
        )}

        <form className="mq-add" onSubmit={add}>
          <input value={query} maxLength={200} placeholder="Tambah lagu: judul - artis, link YouTube, atau link Spotify" onChange={(e) => setQuery(e.target.value)} />
          <Button type="submit" disabled={busy === "add" || !query.trim()}>
            {busy === "add" ? <><LoaderCircle size={16} className="spin" aria-hidden /> Mencari…</> : <><Plus size={16} aria-hidden /> Tambah</>}
          </Button>
        </form>
        {msg.text && <p className={msg.ok ? "ok-text" : "note"}>{msg.text}</p>}

        {st.queue.length > 0 && (
          <ol className="mq-list">
            {st.queue.map((s, i) => (
              <Song key={s.id} s={s}>
                {i > 0 && <Button variant="secondary" size="sm" iconOnly title="Putar berikutnya" aria-label="Putar berikutnya" onClick={() => control("top", s.id)}><ChevronsUp size={16} /></Button>}
                <Button variant="danger" size="sm" iconOnly title="Hapus" aria-label={`Hapus ${s.title}`} onClick={() => control("remove", s.id)}><X size={16} /></Button>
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
      </Group>

      <Group icon={Shuffle} title="Putar otomatis" desc="Kalau tidak ada request, lagu rekomendasi diputar supaya live tidak sepi."
        collapsible summary={set.autoplay ? (set.autoCut ? "Nyala · request langsung diputar" : "Nyala · request menunggu lagu selesai") : "Mati"}>
        <Switch label="Putar lagu rekomendasi kalau antrean kosong" help="Lagu dipilih mirip dengan lagu terakhir. Request penonton tetap didahulukan."
          checked={set.autoplay} onChange={(v) => patch({ autoplay: v })} />
        {set.autoplay && (
          <Switch label="Request langsung menggantikan lagu rekomendasi" help="Kalau mati, request diputar setelah lagu rekomendasi yang sedang jalan selesai."
            checked={set.autoCut} onChange={(v) => patch({ autoCut: v })} />
        )}
        {set.autoplay && st.autoNext && (
          <div><span className="field-label">Rekomendasi berikutnya</span><ol className="mq-list"><Song s={st.autoNext} /></ol></div>
        )}
        {set.autoplay && <Note>Rekomendasi hanya diputar selama tab panel terbuka.</Note>}
      </Group>

      <Group icon={Terminal} title="Cara penonton request" desc="Bagikan ini ke penonton, misal di pin komentar."
        collapsible defaultOpen={!set.enabled} summary="!play, !req, !batal, !skip">
        <div className="sk-cmds">
          <div><code>!play judul - artis</code><span>Minta lagu. Contoh: !play sial - mahalini</span></div>
          <div><code>!req …</code><span>Sama dengan !play.</span></div>
          <div><code>!batal</code><span>Tarik request terakhir milik penonton itu.</span></div>
          <div><code>!skip</code><span>Lewati lagu. Hanya bisa dari akun kamu sendiri.</span></div>
        </div>
        <Note>Selain judul, penonton juga boleh menempel link YouTube atau link lagu Spotify setelah !play. Lagu dari Spotify dicari lalu diputar dari YouTube.</Note>
      </Group>

      <Group icon={ListOrdered} title="Batas request" desc="Supaya antrean tidak kebanjiran dan semua penonton kebagian."
        collapsible summary={`Maks ${duration(set.maxDuration)} per lagu · ${set.queueMax} lagu di antrean · ${set.perUser} per penonton`}>
        <div className="sk-grid2">
          <Slider label="Durasi lagu maksimal" value={set.maxDuration} min={60} max={1200} step={30} format={duration}
            help="Lagu yang lebih panjang ditolak." onChange={(v) => patch({ maxDuration: v })} />
          <Slider label="Antrean maksimal" value={set.queueMax} min={1} max={50} format={(v) => `${v} lagu`}
            help="Kalau penuh, request baru ditolak." onChange={(v) => patch({ queueMax: v })} />
          <Slider label="Lagu per penonton" value={set.perUser} min={1} max={10} format={(v) => `${v} lagu`}
            help="Berapa lagu milik satu penonton yang boleh ada di antrean." onChange={(v) => patch({ perUser: v })} />
          <Slider label="Jeda request per penonton" value={set.cooldown} min={0} max={600} step={10} format={(v) => (v ? duration(v) : "Tanpa jeda")}
            help="Waktu tunggu sebelum penonton yang sama boleh request lagi." onChange={(v) => patch({ cooldown: v })} />
        </div>
      </Group>

      <Group icon={Volume2} title="Volume" desc="Keras-pelannya musik di mini player."
        collapsible summary={`${set.volume}%${set.duck ? " · dikecilkan saat donasi" : ""}`}>
        <Slider label="Volume musik" value={set.volume} min={0} max={100} format={(v) => `${v}%`} onChange={(v) => patch({ volume: v })} />
        <Switch label="Kecilkan musik saat donasi" help="Musik otomatis pelan saat donasi dibacakan atau media share diputar." checked={set.duck} onChange={(v) => patch({ duck: v })} />
      </Group>

      <Note>Biarkan tab panel tetap terbuka selama live dan pastikan audio desktop ikut masuk ke live. Mini player bisa digeser dan diciutkan jadi chip.</Note>
    </div>
  );
}
