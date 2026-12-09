import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GripHorizontal, Maximize2, Minimize2, Music2, Pause, Play, SkipForward, Volume1, Volume2, VolumeX } from "lucide-react";
import { api } from "../api.js";
import { coverOf, isSpotify, mmss, positionOf, useSongPlayer } from "../overlay/youtube.js";
import { geometry, post, tabsSupported, usePlayerLock, useTabMessages } from "./playerTabs.js";
import { usePanelComments } from "./panelComments.js";
import { Button } from "./Button.jsx";

// The floating song-request player of the panel: the only place the requested songs play (an
// overlay's Musik widget just shows them). The
// video plays in a normal YouTube embed here (so it is never an automated download), the sound
// reaches the stream as desktop audio. It can be dragged anywhere and folded into a chip.
// With several panel tabs open only one plays and shows the player (see playerTabs.js); closing it
// moves both to another open tab, and a chip dragged past the bezel into another visible window
// (split windows) moves the music there.

const POS_KEY = "bv.miniplayer2";
const EDGE = 12; // the full player keeps this gap to the screen edge
const CHIP_EDGE = 6; // the folded chip may sit right against it
const HALF_FULL = 168; // half the full player's width
// The centre is kept far enough from the sides for the current width, so nothing is cut off.
const clampX = (cx, half, edge = EDGE) => Math.min(Math.max(cx, half + edge), window.innerWidth - half - edge);
const defaultPos = () => ({ cx: window.innerWidth - HALF_FULL - 20, v: "bottom", y: 20 });
const readPos = () => {
  try {
    return JSON.parse(localStorage.getItem(POS_KEY)) || null;
  } catch {
    return null;
  }
};
const writePos = (v) => {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify(v));
  } catch {
    /* private window: the position is simply not remembered */
  }
};

export default function MiniPlayer() {
  const [st, setSt] = useState(null);
  const settings = useRef(null); // the saved music settings, sent back whole when the volume changes
  const [vol, setVol] = useState(null); // volume being dragged, before the server has it
  const volSave = useRef(null);
  const saved = readPos();
  // Where it sits: cx = its centre from the left (so it opens the same amount to both sides), and
  // y = its distance from the nearer edge, top or bottom (so it grows away from that edge).
  const [pos, setPos] = useState(() => (saved?.pos?.v ? saved.pos : defaultPos()));
  const [chip, setChip] = useState(Boolean(saved?.chip));
  const [peek, setPeek] = useState(false); // chip opened by a tap
  const [hover, setHover] = useState(false);
  const [dragging, setDragging] = useState(false);
  const { leader, takeOver } = usePlayerLock();
  usePanelComments(leader); // comment TTS played here instead of on the overlay
  const shownChip = chip;
  const open = shownChip && (hover || peek || dragging); // stays open while it is dragged
  // half the chip's width folded and opened: measured, so it can touch the bezel when folded and
  // slides away from it just enough to open in full
  const [half, setHalf] = useState({ fold: 40, open: 230 });
  const inner = useRef(null);
  const gapW = useRef(0);
  const root = useRef(null);
  const drag = useRef(null);
  const [, tick] = useState(0);

  // panel mode is checked slowly; while it is on, the queue is followed closely
  useEffect(() => {
    let alive = true;
    let timer = null;
    const load = async () => {
      try {
        const r = await api("/api/streamer/music?player=1");
        if (!alive) return;
        settings.current = r.settings;
        // the panel always plays the requests; an overlay only shows them
        setSt(r.settings.enabled ? { ...r.state, got: Date.now() } : null);
        timer = setTimeout(load, r.settings.enabled ? 2000 : 15000);
      } catch {
        if (alive) timer = setTimeout(load, 15000);
      }
    };
    load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const report = useCallback((id, event) => {
    api("/api/streamer/music/event", { method: "POST", body: { id, event } }).catch(() => {});
  }, []);
  // the slider is heard at once; the setting is saved a moment after it stops moving
  const changeVolume = (v) => {
    setVol(v);
    clearTimeout(volSave.current);
    volSave.current = setTimeout(async () => {
      if (!settings.current) return;
      try {
        const r = await api("/api/streamer/music", { method: "PUT", body: { ...settings.current, volume: v } });
        settings.current = r.settings;
        setSt((old) => (old ? { ...old, volume: r.state.volume } : old));
      } catch {
        /* kept for this session; the next drag tries again */
      }
      setVol((now) => (now === v ? null : now));
    }, 500);
  };
  useEffect(() => () => clearTimeout(volSave.current), []);
  const heard = useMemo(() => (st && vol != null ? { ...st, volume: vol } : st), [st, vol]);
  const volume = vol ?? st?.volume ?? 60;
  const { box, playing: playingHere, start } = useSongPlayer(heard, Boolean(st) && leader, report);
  const playing = playingHere;
  const [ghost, setGhost] = useState(null); // a chip being dragged here from another window
  const others = useRef(new Map()); // tab id -> its window on the screen
  const target = useRef(null); // the window the chip is over while dragged out of this one

  useTabMessages((m) => {
    switch (m.type) {
      case "geom?":
        post({ type: "geom", to: m.from, g: geometry() });
        break;
      case "geom":
        others.current.set(m.from, m.g);
        break;
      case "ghost":
        setGhost(m.off ? null : { x: m.x, y: m.y });
        break;
      case "handoff": {
        // the chip was dropped in this window: it appears where it was let go, and plays here
        setGhost(null);
        const h = 44;
        const top = Math.min(Math.max(CHIP_EDGE, m.y - h / 2), window.innerHeight - h - CHIP_EDGE);
        const v = top + h / 2 > window.innerHeight / 2 ? "bottom" : "top";
        setPos({ cx: m.x, v, y: v === "top" ? top : window.innerHeight - top - h });
        setChip(Boolean(m.chip));
        takeOver();
        break;
      }
      default:
    }
  });
  useEffect(() => {
    if (!ghost) return undefined;
    const t = setTimeout(() => setGhost(null), 1500); // the drag stopped sending
    return () => clearTimeout(t);
  }, [ghost]);
  // "Mulai putar" only when the player stays silent for a while, not during a short buffer
  const [stuck, setStuck] = useState(false);
  const waiting = Boolean(st?.current && !st.paused && !playing);
  useEffect(() => {
    if (!waiting) {
      setStuck(false);
      return undefined;
    }
    const t = setTimeout(() => setStuck(true), 4000);
    return () => clearTimeout(t);
  }, [waiting]);

  useEffect(() => writePos({ pos, chip }), [pos, chip]);

  const control = async (action) => {
    try {
      const r = await api("/api/streamer/music/control", { method: "POST", body: { action } });
      setSt({ ...r.state, got: Date.now() });
    } catch {
      /* the next poll shows the real state */
    }
  };

  // Dragging: it may start anywhere on it, buttons included (a press that does not move is still
  // a click). It ends on release, on a cancelled pointer, on a lost capture, or when the mouse
  // turns out to be up already, so it can never stay stuck to the pointer.
  const endDrag = (drop) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const over = target.current;
    target.current = null;
    if (!d.moved) {
      if (drop && shownChip && !d.onButton) setPeek((v) => !v); // a tap (touch has no hover) shows the controls
      return;
    }
    setDragging(false);
    // a drag that ended on a button is not a click on it
    const eat = (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    window.addEventListener("click", eat, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 0);
    if (over && drop) {
      // dropped on another window: that tab plays from now on (it steals the lock)
      post({ type: "handoff", to: over.id, x: over.x, y: over.y, chip: shownChip });
      return;
    }
    if (over) post({ type: "ghost", to: over.id, off: true });
    // keep the remembered centre where it is really shown, so the next fold/open does not jump
    const r = root.current?.getBoundingClientRect();
    if (r) setPos((p) => ({ ...p, cx: r.left + r.width / 2 }));
  };
  const onDown = (e) => {
    if (e.button !== 0 || drag.current) return;
    const r = root.current.getBoundingClientRect();
    drag.current = {
      id: e.pointerId, dx: e.clientX - (r.left + r.width / 2), dy: e.clientY - r.top,
      x0: e.clientX, y0: e.clientY, moved: false, onButton: Boolean(e.target.closest("button")),
    };
    if (leader && tabsSupported) {
      others.current.clear();
      post({ type: "geom?" }); // where are the other windows, in case it is dragged out
    }
  };
  const onMove = (e) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    if (e.pointerType === "mouse" && e.buttons === 0) {
      endDrag(true); // the release was missed: let go now
      return;
    }
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 5) return; // a tap or a click, not a drag
      d.moved = true;
      setDragging(true);
      try {
        root.current.setPointerCapture(e.pointerId); // keep the moves coming, even past the window
      } catch {
        /* the pointer is already gone */
      }
    }
    // past this window's edge: is another visible window under the pointer?
    const out = e.clientX < 0 || e.clientY < 0 || e.clientX > window.innerWidth || e.clientY > window.innerHeight;
    let over = null;
    if (out && leader) {
      for (const [id, g] of others.current) {
        if (g.visible && e.screenX >= g.left && e.screenX <= g.left + g.w && e.screenY >= g.top && e.screenY <= g.top + g.h) {
          over = { id, x: e.screenX - g.left, y: e.screenY - g.top };
          break;
        }
      }
    }
    if (target.current && target.current.id !== over?.id) post({ type: "ghost", to: target.current.id, off: true });
    target.current = over;
    if (over) post({ type: "ghost", to: over.id, x: over.x, y: over.y });
    const h = root.current.offsetHeight;
    const edge = shownChip ? CHIP_EDGE : EDGE;
    const top = Math.min(Math.max(edge, e.clientY - d.dy), window.innerHeight - h - edge);
    const v = top + h / 2 > window.innerHeight / 2 ? "bottom" : "top";
    setPos({ cx: e.clientX - d.dx, v, y: v === "top" ? top : window.innerHeight - top - h });
  };
  const onUp = (e) => {
    if (drag.current && e.pointerId === drag.current.id) endDrag(true);
  };
  const onCancel = (e) => {
    if (drag.current && e.pointerId === drag.current.id) endDrag(false);
  };
  useEffect(() => {
    const stop = () => endDrag(false); // switching window/tab mid-drag
    window.addEventListener("blur", stop);
    return () => window.removeEventListener("blur", stop);
  });

  // Keep it whole on screen: after folding/opening (it is taller when open) and on resize.
  const fit = useCallback(() => {
    const el = root.current;
    if (!el) return;
    const h = el.offsetHeight;
    const edge = el.classList.contains("chip") ? CHIP_EDGE : EDGE;
    setPos((p) => {
      const y = Math.min(Math.max(edge, p.y), Math.max(edge, window.innerHeight - h - edge));
      return y === p.y ? p : { ...p, y };
    });
  }, []);
  useEffect(() => {
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [fit]);

  // measure the chip: folded width now, opened width = folded + the hidden controls (every render;
  // it only sets state when the size really changed)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !shownChip) return;
    const fold = open ? half.fold : el.offsetWidth / 2;
    // opened, the empty middle of the folded pill gives way to the title and controls
    if (!open) gapW.current = el.querySelector(".mp-island-gap")?.offsetWidth || 0;
    const full = fold * 2 - gapW.current + (inner.current?.scrollWidth || 380) + 12;
    if (Math.abs(fold - half.fold) > 1 || Math.abs(full / 2 - half.open) > 1) setHalf({ fold, open: full / 2 });
  });

  // Fold/open morphs from the old box to the new one (FLIP) instead of jumping.
  const before = useRef(null);
  const toggle = (next) => {
    if (root.current) before.current = root.current.getBoundingClientRect();
    setPeek(false);
    setChip(next);
  };
  useLayoutEffect(() => {
    fit();
    const el = root.current;
    const a = before.current;
    before.current = null;
    if (!el || !a || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const b = el.getBoundingClientRect();
    const dx = a.left + a.width / 2 - (b.left + b.width / 2);
    const dy = pos.v === "bottom" ? a.bottom - b.bottom : a.top - b.top;
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${a.width / b.width}, ${a.height / b.height})`, opacity: 0.6 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 360, easing: "cubic-bezier(0.2, 0.9, 0.25, 1)", transformOrigin: pos.v === "bottom" ? "50% 100%" : "50% 0%" },
    );
  }, [chip]); // eslint-disable-line react-hooks/exhaustive-deps

  const ghostEl = ghost && createPortal(
    <div className="mp-ghost" style={{ left: ghost.x, top: ghost.y }} aria-hidden><span className="mp-eq on"><i /><i /><i /><i /></span> Lepas di sini</div>,
    document.body,
  );
  // only the tab that plays shows the player; the others stay clean (they only show where a
  // dragged chip would land)
  if (!st || !leader) return ghostEl || null;
  const cur = st.current;
  const at = positionOf(st);
  const stalled = cur && !st.paused && !playing && stuck;
  // a song from a Spotify link looks like that track: its album cover over the video and the
  // album's colour behind it (the sound is still the YouTube video underneath)
  const spot = isSpotify(cur);
  const left = !shownChip ? clampX(pos.cx, HALF_FULL) : open ? clampX(pos.cx, half.open, EDGE) : clampX(pos.cx, half.fold, CHIP_EDGE);
  const style = { ...(spot && cur.tint ? { "--tint": cur.tint } : null), left, [pos.v]: shownChip ? Math.max(CHIP_EDGE, pos.y) : Math.max(EDGE, pos.y), transformOrigin: pos.v === "bottom" ? "50% 100%" : "50% 0%" };

  return (<>{ghostEl}{createPortal(
    <div ref={root} className={"mp" + (shownChip ? " chip" : "") + (spot ? " spot" : "") + (cur && !st.paused && playing ? " live" : "") + (open ? " open" : "") + (dragging ? " dragging" : "")} style={style}
      onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
      onPointerLeave={() => {
        setHover(false);
        setPeek(false);
      }}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel} onLostPointerCapture={onUp}
      onDragStart={(e) => e.preventDefault()}>
      <div className="mp-video" aria-hidden={chip}>
        <div ref={box} />
        {spot && !shownChip && (
          <div className="mp-art" key={cur.id}>
            <img className="mp-art-bg" src={cur.cover} alt="" draggable={false} />
            <img className="mp-art-cover" src={cur.cover} alt="" draggable={false} />
          </div>
        )}
      </div>
      {shownChip ? (
        // Dynamic-Island style: folded it is a long black pill with the cover on the left and the
        // sound wave on the right; hovering opens the title and controls between them
        <div className="mp-island">
          {cur
            ? <img className="mp-island-cover" src={coverOf(cur)} alt="" draggable={false} />
            : <span className="mp-island-cover empty" aria-hidden><Music2 size={15} /></span>}
          <span className="mp-island-gap" aria-hidden />
          <div className="mp-island-full"><div className="mp-island-inner" ref={inner}>
            {cur ? (
              <>
                <span className="mp-island-text">
                  <b title={cur.title}>{cur.title}</b>
                  <em>{mmss(at)} / {mmss(cur.duration)} · {cur.auto ? "otomatis" : `req ${cur.by}`}</em>
                </span>
                {stalled && <button type="button" className="mp-ib" title="Mulai putar" aria-label="Mulai putar" onClick={start}><Play size={15} /></button>}
                {st.paused
                  ? <button type="button" className="mp-ib" title="Lanjut" aria-label="Lanjut" onClick={() => control("resume")}><Play size={15} /></button>
                  : <button type="button" className="mp-ib" title="Jeda" aria-label="Jeda" onClick={() => control("pause")}><Pause size={15} /></button>}
                <button type="button" className="mp-ib" title="Skip" aria-label="Skip" onClick={() => control("skip")}><SkipForward size={15} /></button>
              </>
            ) : (
              <span className="mp-island-text"><b>Antrean kosong</b><em>!play judul - artis</em></span>
            )}
            <button type="button" className="mp-ib" title="Buka player" aria-label="Buka player" onClick={() => toggle(false)}><Maximize2 size={14} /></button>
          </div></div>
          <span className={"mp-wave" + (cur && !st.paused && playing ? " on" : "")} role="img" aria-label={cur ? (st.paused ? "Dijeda" : "Sedang diputar") : "Antrean kosong"}>
            <i /><i /><i /><i /><i /><i /><i />
          </span>
          {cur && <span className="mp-island-bar"><i style={{ width: `${(at / cur.duration) * 100}%` }} /></span>}
        </div>
      ) : (
        <>
          <div className="mp-head">
            <GripHorizontal size={16} aria-hidden />
            <span>Request lagu</span>
            <button type="button" className="mp-min" title="Ciutkan jadi chip" aria-label="Ciutkan jadi chip" onClick={() => toggle(true)}><Minimize2 size={14} aria-hidden /> Ciutkan</button>
          </div>
          {cur ? (
            <div className="mp-body">
              {spot && <span className="mp-spot-tag">Dari link Spotify</span>}
              <b title={cur.title}>{cur.title}</b>
              {spot && <span className="mp-artist">{cur.channel}</span>}
              <em>{cur.auto ? "Rekomendasi otomatis" : `req ${cur.by}`} · {mmss(at)} / {mmss(cur.duration)}</em>
              <div className="mq-bar"><i style={{ width: `${(at / cur.duration) * 100}%` }} /></div>
              <div className="mp-ctl">
                {stalled && <Button size="sm" onClick={start}><Play size={14} aria-hidden /> Mulai putar</Button>}
                {st.paused
                  ? <Button size="sm" onClick={() => control("resume")}><Play size={14} aria-hidden /> Lanjut</Button>
                  : <Button variant="secondary" size="sm" onClick={() => control("pause")}><Pause size={14} aria-hidden /> Jeda</Button>}
                <Button variant="secondary" size="sm" onClick={() => control("skip")}><SkipForward size={14} aria-hidden /> Skip</Button>
                <span className="dim">{st.queue.length} antre</span>
              </div>
              <label className="mp-vol" title="Volume musik">
                <button type="button" className="mp-ib" aria-label={volume ? "Bisukan" : "Nyalakan suara"}
                  onClick={() => changeVolume(volume ? 0 : 60)}>
                  {volume === 0 ? <VolumeX size={15} /> : volume < 50 ? <Volume1 size={15} /> : <Volume2 size={15} />}
                </button>
                <input type="range" min={0} max={100} value={volume} aria-label="Volume musik"
                  style={{ "--p": `${volume}%` }} onChange={(e) => changeVolume(Number(e.target.value))} />
                <span className="mp-vol-n">{volume}%</span>
              </label>
            </div>
          ) : (
            <p className="mp-empty">Belum ada lagu. Penonton bisa ketik <code>!play judul - artis</code>.</p>
          )}
        </>
      )}
    </div>,
    document.body,
  )}</>);
}
