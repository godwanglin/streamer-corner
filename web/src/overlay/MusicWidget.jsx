import { useEffect, useState } from "react";
import { Check, ListMusic, Music2, X } from "lucide-react";
import { coverOf, isSpotify, mmss, positionOf } from "./youtube.js";

// "Musik (request)": the song viewers asked for with !play / !req in the TikTok LIVE chat. It only
// shows what plays (title, time, paused, queue) from the server's state; the sound comes from
// the mini player in the streamer's panel, so this widget never loads a YouTube player.

const SAMPLE = {
  current: { id: "sample", videoId: "", title: "Judul lagu yang di-request", channel: "Nama artis", duration: 214, by: "penonton_setia" },
  elapsed: 64000, paused: false, got: 0,
  queue: [
    { id: "q1", title: "Lagu antrean berikutnya", channel: "Artis", by: "budi.gaming" },
    { id: "q2", title: "Satu lagi di antrean", channel: "Artis", by: "sultan_live" },
  ],
};

export function MusicWidget({ item, bus, preview }) {
  const { showQueue = true, queueCount = 3, notes = true, cover = true } = item.props;
  const [st, setSt] = useState(null);
  const [note, setNote] = useState(null);
  const [, tick] = useState(0);

  useEffect(() => {
    let hide = null;
    const off = bus.on((ev) => {
      if (ev.type === "music") setSt(ev);
      else if (ev.type === "musicNote" && notes) {
        clearTimeout(hide);
        setNote(ev);
        hide = setTimeout(() => setNote(null), 6000);
      }
    });
    return () => {
      off();
      clearTimeout(hide);
    };
  }, [bus, notes]);

  // the progress bar moves on its own between server updates
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, []);

  const shown = st?.current ? st : preview ? { ...SAMPLE, got: Date.now() } : st;
  const cur = shown?.current;
  const pos = cur ? (shown === st ? positionOf(st) : 64) : 0;
  const s = Math.min(item.w / 720, item.h / 260);
  const queue = (shown?.queue || []).slice(0, showQueue ? queueCount : 0);

  return (
    <div className="ov-music" style={{ "--s": s }}>
      {cur && (
        <div className="ov-music-card" key={cur.id}>
          {cover && (
            // the cover is dimmed so the beat on top reads; the bars move only while it plays
            <span className={"ov-music-cover" + (shown.paused ? " paused" : " playing") + (isSpotify(cur) ? " spot" : "")}>
              {coverOf(cur, true) ? <img src={coverOf(cur, true)} alt="" /> : <Music2 className="ov-music-noimg" />}
              <span className="ov-music-eq" aria-hidden><i /><i /><i /><i /><i /></span>
            </span>
          )}
          <div className="ov-music-info">
            <span className="ov-music-label"><Music2 /> {shown.paused ? "Dijeda" : "Sedang diputar"}{isSpotify(cur) && <em className="ov-music-spot">Spotify</em>}</span>
            <b className="ov-music-title">{cur.title}</b>
            <span className="ov-music-meta">{cur.channel}{cur.auto ? "" : cur.by ? ` · req ${cur.by}` : ""}</span>
            <div className="ov-music-bar"><i style={{ width: `${cur.duration ? (pos / cur.duration) * 100 : 0}%` }} /></div>
            <span className="ov-music-time">{mmss(pos)} / {mmss(cur.duration)}</span>
          </div>
        </div>
      )}
      {queue.length > 0 && (
        <ol className="ov-music-queue">
          <li className="ov-music-qhead"><ListMusic /> Berikutnya</li>
          {queue.map((q) => (
            <li key={q.id}><span>{q.title}</span><em>{q.by}</em></li>
          ))}
        </ol>
      )}
      {note && (
        <div className={"ov-music-note" + (note.ok ? " ok" : " bad")} key={note.id}>
          {note.ok ? <Check /> : <X />}
          <span><b>{note.by}</b> {note.ok ? (note.reason === "dibatalkan" ? `membatalkan ${note.title}` : `menambahkan ${note.title}`) : note.title ? `${note.title}: ${note.reason}` : note.reason}</span>
        </div>
      )}
    </div>
  );
}
