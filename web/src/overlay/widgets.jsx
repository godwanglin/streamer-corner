import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Gift, HandCoins, Image, ListOrdered, MessageCircle, Rows3, Timer, Trophy, Type } from "lucide-react";
import { fmtSeconds } from "../components/Dropdown.jsx";
import { mediaEmbed, resolveYouTube } from "./media.js";
import { FittedDonation } from "./DonationCard.jsx";
import { useDonationStyle } from "./donationStyle.js";
import "./overlay.css";

// ------------------------------------------------------------------ canvas + widget catalog

export const CANVAS = { "16:9": { w: 1920, h: 1080 }, "9:16": { w: 1080, h: 1920 } };

// Every widget the overlay can hold: label, default box and default settings.
export const WIDGETS = {
  alert: { label: "Notifikasi gift", Icon: Gift, desc: "Popup setiap kali ada gift masuk, dengan gambar gift dan efeknya di game.", base: { w: 760, h: 220 }, props: { duration: 5, showEffect: true, combo: true } },
  feed: { label: "Feed gift", Icon: Rows3, desc: "Daftar gift terakhir yang bergulir, untuk dipasang di pinggir layar.", base: { w: 640, h: 360 }, props: { max: 5, fade: 30, showEffect: true } },
  image: { label: "Gambar", Icon: Image, desc: "Gambar dari koleksimu: logo, bingkai, atau stiker.", base: { w: 400, h: 300 }, props: { assetId: "", fit: "contain", opacity: 100, radius: 0 } },
  text: { label: "Teks", Icon: Type, desc: "Tulisan bebas, misalnya nama channel atau ucapan.", base: { w: 600, h: 120 }, props: { text: "Teks overlay", size: 64, color: "#ffffff", align: "center", style: "outline" } },
  win: { label: "Panel WIN", Icon: Trophy, desc: "Angka WIN streamer, ikut berubah dari dalam game.", base: { w: 420, h: 150 }, props: {} },
  jail: { label: "Timer kurungan", Icon: Timer, desc: "Sisa waktu kurungan, ikut hitungan di dalam game.", base: { w: 460, h: 130 }, props: {} },
  donate: { label: "Donasi", Icon: HandCoins, desc: "Notifikasi donasi Saweria dan Sociabuzz. Tampilannya diatur di Gaya donasi.", base: { w: 760, h: 220 }, props: { duration: 6 } },
  gifts: { label: "Daftar gift", Icon: ListOrdered, desc: "Daftar gift dan efeknya di game, dari halaman Interaksi gift. Bergantian sendiri kalau tidak muat.", base: { w: 620, h: 520 }, props: { title: "Kirim gift, ubah game!", perPage: 5, pageSec: 8, sort: "cheap", showCoins: true } },
  comments: { label: "Suara komentar", Icon: MessageCircle, desc: "Membacakan komentar live TikTok. Suara dan jedanya diatur di panel TTS komentar.", base: { w: 760, h: 140 }, props: { caption: true, captionSec: 6 } },
};

// Donation readings come first: while a donation is on screen, comment readings wait.
// Each donation widget holds the gate while it shows one, so two widgets on one page never
// open it for each other.
export const donationGate = {
  busy: false,
  holders: new Set(),
  subs: new Set(),
  set(holder, v) {
    if (v) this.holders.add(holder);
    else this.holders.delete(holder);
    const busy = this.holders.size > 0;
    if (this.busy === busy) return;
    this.busy = busy;
    this.subs.forEach((fn) => fn(busy));
  },
};

export function TypeIcon({ type, size = 16, ...rest }) {
  const Icon = WIDGETS[type]?.Icon;
  return Icon ? <Icon size={size} strokeWidth={2.25} aria-hidden {...rest} /> : null;
}

export const newItemId = () => Math.random().toString(36).slice(2, 10);

export function makeItem(type, canvas, existing = []) {
  const def = WIDGETS[type];
  const n = existing.filter((i) => i.type === type).length + 1;
  const w = Math.min(def.base.w, canvas.w - 40);
  const h = Math.min(def.base.h, canvas.h - 40);
  return {
    id: newItemId(), type, name: n > 1 ? `${def.label} ${n}` : def.label,
    x: Math.round((canvas.w - w) / 2), y: Math.round((canvas.h - h) / 2), w, h, hidden: false, locked: false,
    props: { ...def.props },
  };
}

// Ready-made layouts for a new overlay ("template").
export function templateItems(aspect, kind) {
  if (kind !== "starter") return [];
  const c = CANVAS[aspect];
  const alert = makeItem("alert", c);
  const feed = makeItem("feed", c);
  if (aspect === "16:9") {
    Object.assign(alert, { x: 580, y: 60 });
    Object.assign(feed, { x: 40, y: 660 });
  } else {
    Object.assign(alert, { x: 40, y: 260, w: 1000, h: 260 });
    Object.assign(feed, { x: 40, y: 1240, w: 640, h: 400 });
  }
  return [alert, feed];
}

// ------------------------------------------------------------------ gift catalog (images)

let catalogPromise = null;
export function loadGiftCatalog() {
  if (!catalogPromise) {
    catalogPromise = fetch("/tiktok-gifts/gifts.json")
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => {
        const byId = new Map();
        const byName = new Map();
        for (const g of list) {
          byId.set(g.id, g);
          if (!byName.has(g.name.toLowerCase())) byName.set(g.name.toLowerCase(), g);
        }
        return { list, byId, byName };
      })
      .catch(() => ({ list: [], byId: new Map(), byName: new Map() }));
  }
  return catalogPromise;
}

export function useGiftCatalog() {
  const [cat, setCat] = useState(null);
  useEffect(() => {
    let live = true;
    loadGiftCatalog().then((c) => live && setCat(c));
    return () => {
      live = false;
    };
  }, []);
  return cat;
}

function giftImage(cat, ev) {
  if (!cat) return null;
  const g = (ev.giftId && cat.byId.get(ev.giftId)) || cat.byName.get(String(ev.gift || "").toLowerCase());
  return g ? "/" + g.image : null;
}

// ------------------------------------------------------------------ gift bus

// A tiny event emitter: the page pushes gifts in, every widget listens. The newest game
// state is kept, because a widget only starts listening after it is drawn and would
// otherwise miss the report that arrived with the page.
export function createBus() {
  const subs = new Set();
  let state = null;
  return {
    emit: (ev) => {
      if (ev.type === "state") state = ev;
      subs.forEach((fn) => fn(ev));
    },
    on: (fn) => {
      subs.add(fn);
      if (state) fn(state);
      return () => subs.delete(fn);
    },
  };
}

const dots = (n) => Number(n || 0).toLocaleString("id-ID");

// What the gift did in game, e.g. "💩 +50.000 kotoran". Empty when the game default ran.
export function describeEffect(ev) {
  if (!ev.actionLabel) return "";
  const total = (ev.value || 0) * Math.max(1, ev.amount || 1);
  const label = ev.actionLabel;
  const icon = label.split(" ")[0];
  switch (ev.action) {
    case "Kotoran": return `${icon} +${dots(total)} kotoran`;
    case "Flood": return `${icon} -${dots(total)} kotoran`;
    case "WinAdd": return `${icon} +${total} WIN`;
    case "WinRemove": return `${icon} -${total} WIN`;
    case "ResetDirt": return `${icon} kotoran direset, -${total} WIN`;
    case "Jail": return `${icon} +${fmtSeconds(total)} dikurung`;
    case "Unjail": return `${icon} -${fmtSeconds(total)} kurungan`;
    case "Helper": return `${label} ${fmtSeconds(ev.value || 0)}`;
    default: return label;
  }
}

export const SAMPLE_GIFTS = [
  { gift: "Rose", giftId: 5655, sender: "penonton_setia", amount: 5, coins: 1, action: "Kotoran", actionLabel: "💩 Kotoran", value: 5000, unit: "kotoran" },
  { gift: "Corgi", giftId: 6267, sender: "budi.gaming", amount: 1, coins: 299, action: "Jail", actionLabel: "🔒 Kurung Maskot", value: 30, unit: "detik" },
  { gift: "Galaxy", giftId: 11046, sender: "sultan_live", amount: 1, coins: 1000, action: "Flood", actionLabel: "🌊 Banjir Bersih", value: 100000, unit: "kotoran" },
];

const sameCombo = (a, b) => a && b && a.sender === b.sender && a.gift === b.gift;

// ------------------------------------------------------------------ widgets

function GiftIcon({ src, className }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) return <span className={className + " gift-fallback"}>🎁</span>;
  return <img className={className} src={src} alt="" onError={() => setBroken(true)} />;
}

// One gift at a time, big. Repeats of the same gift from the same viewer add up (combo).
export function AlertWidget({ item, bus, preview, catalog }) {
  const { duration = 5, showEffect = true, combo = true } = item.props;
  const [current, setCurrent] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const queue = useRef([]);
  const timer = useRef(null);
  const cur = useRef(null);

  useEffect(() => {
    const clear = () => {
      clearTimeout(timer.current);
      timer.current = null;
    };
    const showNext = () => {
      clear();
      const next = queue.current.shift();
      cur.current = next || null;
      setLeaving(false);
      setCurrent(next ? { ...next, key: next.id + ":" + Date.now() } : null);
      if (!next) return;
      schedule();
    };
    const schedule = () => {
      clear();
      // a long line of gifts goes faster so nobody waits minutes for their alert
      const secs = queue.current.length > 4 ? Math.min(duration, 2) : duration;
      timer.current = setTimeout(() => {
        setLeaving(true);
        timer.current = setTimeout(showNext, 350);
      }, Math.max(1, secs) * 1000);
    };
    const off = bus.on((ev) => {
      if (ev.type !== "gift") return;
      if (combo && sameCombo(cur.current, ev)) {
        cur.current = { ...cur.current, amount: (cur.current.amount || 1) + (ev.amount || 1) };
        const merged = cur.current;
        setCurrent((c) => (c ? { ...c, amount: merged.amount, bump: (c.bump || 0) + 1 } : c));
        setLeaving(false);
        schedule();
        return;
      }
      const last = queue.current[queue.current.length - 1];
      if (combo && sameCombo(last, ev)) {
        last.amount = (last.amount || 1) + (ev.amount || 1);
        return;
      }
      queue.current.push({ ...ev });
      if (queue.current.length > 30) queue.current.shift();
      if (!cur.current) showNext();
    });
    return () => {
      off();
      clear();
      // settings changed (or the widget went away): start clean, or a stale cur.current
      // would block every later alert
      queue.current = [];
      cur.current = null;
      setCurrent(null);
      setLeaving(false);
    };
  }, [bus, duration, combo]);

  const ev = current || (preview ? { ...SAMPLE_GIFTS[0], key: "sample" } : null);
  if (!ev) return null;
  const s = Math.min(item.w / 760, item.h / 220);
  const effect = showEffect ? describeEffect(ev) : "";
  return (
    <div className="ov-alert-wrap" style={{ "--s": s }}>
      <div key={ev.key} className={"ov-alert" + (leaving ? " out" : "")}>
        <GiftIcon className="ov-alert-img" src={giftImage(catalog, ev)} />
        <div className="ov-alert-text">
          <div className="ov-alert-sender">@{ev.sender || "penonton"}</div>
          <div className="ov-alert-gift">
            {ev.gift}
            {(ev.amount || 1) > 1 && <span key={ev.bump || 0} className="ov-combo">x{ev.amount}</span>}
          </div>
          {effect && <div className="ov-alert-effect">{effect}</div>}
        </div>
      </div>
    </div>
  );
}

// The last few gifts, newest on top; old rows fade out after `fade` seconds (0 = stay).
export function FeedWidget({ item, bus, preview, catalog }) {
  const { max = 5, fade = 30, showEffect = true } = item.props;
  const [rows, setRows] = useState([]);

  useEffect(() => {
    return bus.on((ev) => {
      if (ev.type !== "gift") return;
      setRows((list) => {
        const now = Date.now();
        const top = list[0];
        if (top && sameCombo(top, ev) && now - top.at < 4000) {
          return [{ ...top, amount: (top.amount || 1) + (ev.amount || 1), at: now }, ...list.slice(1)];
        }
        return [{ ...ev, key: ev.id + ":" + now, at: now }, ...list].slice(0, Math.max(1, max));
      });
    });
  }, [bus, max]);

  useEffect(() => {
    if (!fade) return undefined;
    const t = setInterval(() => {
      const cut = Date.now() - fade * 1000;
      setRows((list) => (list.some((r) => r.at < cut) ? list.filter((r) => r.at >= cut) : list));
    }, 1000);
    return () => clearInterval(t);
  }, [fade]);

  const shown = rows.length ? rows : preview ? SAMPLE_GIFTS.map((g, i) => ({ ...g, key: "s" + i })) : [];
  const rowH = item.h / Math.max(1, max);
  const s = Math.min(rowH / 64, item.w / 640);
  return (
    <div className="ov-feed" style={{ "--s": s }}>
      {shown.slice(0, max).map((ev) => {
        const effect = showEffect ? describeEffect(ev) : "";
        return (
          <div key={ev.key} className="ov-feed-row">
            <GiftIcon className="ov-feed-img" src={giftImage(catalog, ev)} />
            <span className="ov-feed-text">
              <b>@{ev.sender || "penonton"}</b> {ev.gift}
              {(ev.amount || 1) > 1 && <span className="ov-combo">x{ev.amount}</span>}
            </span>
            {effect && <span className="ov-feed-effect">{effect}</span>}
          </div>
        );
      })}
    </div>
  );
}

export function ImageWidget({ item, preview }) {
  const { assetId, fit = "contain", opacity = 100, radius = 0 } = item.props;
  if (!assetId) return preview ? <div className="ov-placeholder">🖼️ Pilih gambar</div> : null;
  return (
    <img className="ov-image" src={`/api/overlay-assets/${assetId}`} alt=""
      style={{ objectFit: fit, opacity: opacity / 100, borderRadius: radius }} draggable={false} />
  );
}

// Text shrinks to fit its box; props.size is the largest it may get.
export function TextWidget({ item }) {
  const { text = "", size = 64, color = "#ffffff", align = "center", style = "outline" } = item.props;
  const box = useRef(null);
  const [fit, setFit] = useState(size);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const overflows = (px) => {
      el.style.fontSize = px + "px";
      return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    };
    let lo = 12;
    let hi = Math.max(12, size);
    if (!overflows(hi)) lo = hi;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (overflows(mid)) hi = mid;
      else lo = mid;
    }
    el.style.fontSize = lo + "px";
    setFit(lo);
  }, [text, size, style, item.w, item.h]);

  return (
    <div ref={box} className={"ov-text " + style} style={{ fontSize: fit, color, textAlign: align, justifyContent: { left: "flex-start", center: "center", right: "flex-end" }[align] }}>
      <span>{text}</span>
    </div>
  );
}

// ------------------------------------------------------------------ game state (wins + jail)
//
// The game server reports {wins, target, jailEnds} and the page pushes it onto the bus as
// a "state" event. Both widgets below read the newest one; until the first report they show
// sample numbers so the editor isn't empty.

const useGameState = (bus) => {
  const [state, setState] = useState(null);
  useEffect(() => bus.on((ev) => ev.type === "state" && setState(ev)), [bus]);
  return state;
};

const pad = (n) => String(n).padStart(2, "0");

// "1:05:09" over an hour, "12:04" under, like the cage sign in the game.
export const fmtClock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  return h > 0 ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
};

// WIN x/target with the same progress bar the in-game panel has.
export function WinWidget({ item, bus, preview }) {
  const state = useGameState(bus);
  const wins = state ? state.wins : preview ? 7 : 0;
  const target = Math.max(1, state ? state.target : preview ? 10 : 1);
  const s = Math.min(item.w / 420, item.h / 150);
  const full = wins >= target;
  return (
    <div className="ov-win" style={{ "--s": s }}>
      <div className="ov-win-label">🏆 WIN</div>
      <div className="ov-win-value">{wins}<span>/{target}</span></div>
      <div className="ov-win-bar"><i className={full ? "full" : ""} style={{ width: `${Math.max(0, Math.min(100, (wins / target) * 100))}%` }} /></div>
    </div>
  );
}

// Counts down to the moment the cage opens. Hidden while the streamer is free,
// except in the editor where it shows a sample so it can be positioned.
export function JailWidget({ item, bus, preview }) {
  const state = useGameState(bus);
  const [now, setNow] = useState(Date.now());
  const ends = state?.jailEnds || 0;
  const running = ends > now;

  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [running]);

  const s = Math.min(item.w / 460, item.h / 130);
  if (!running) {
    return preview ? <div className="ov-jail idle" style={{ "--s": s }}>🔒 DIKURUNG 1:30</div> : null;
  }
  return <div className="ov-jail" style={{ "--s": s }}>🔒 DIKURUNG {fmtClock(ends - now)}</div>;
}


const SAMPLE_DONATION = { name: "budi.gaming", amount: 50000, message: "Semangat streamingnya!" };

// YouTube's own player API, loaded once per page. A plain autoplay iframe never starts in a
// browser source that was opened in the background; their player does, the way Sociabuzz plays
// its media shares.
let ytApiPromise = null;
function loadYouTubeApi() {
  if (!ytApiPromise) {
    ytApiPromise = new Promise((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prev?.();
        resolve(window.YT);
      };
      if (window.YT?.Player) {
        resolve(window.YT);
        return;
      }
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      tag.onerror = () => {
        // a blocked or failed load is tried again on the next media share, not cached forever
        tag.remove();
        ytApiPromise = null;
        reject(new Error("youtube api"));
      };
      document.head.appendChild(tag);
    });
  }
  return ytApiPromise;
}

// The video a donor attached. Resolved once per link; a link we can't play shows nothing.
function MediaShare({ type, url, seconds, start = 0, onFail }) {
  const box = useRef(null);
  const [embed, setEmbed] = useState(() => mediaEmbed(type, url));
  const [dead, setDead] = useState(false);

  useEffect(() => {
    const known = mediaEmbed(type, url);
    setEmbed(known);
    setDead(false);
    if (known || !url || !["youtube", "shorts"].includes(String(type || "").toLowerCase())) return undefined;
    let live = true;
    resolveYouTube(url).then((found) => {
      if (live && found) setEmbed(found);
    });
    return () => {
      live = false;
    };
  }, [type, url]);

  useEffect(() => {
    if (embed?.kind !== "youtube" || !box.current) return undefined;
    let player = null;
    let stopped = false;
    const giveUp = setTimeout(() => setDead(true), 8000);
    loadYouTubeApi().then((YT) => {
      if (stopped || !box.current) return;
      const origin = window.location.origin.split("?")[0];
      player = new YT.Player(box.current, {
        videoId: embed.videoId,
        playerVars: {
          autoplay: 0, controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1,
          iv_load_policy: 3, cc_load_policy: 0, enablejsapi: 1, origin, widget_referrer: origin,
        },
        events: {
          onReady: (e) => {
            clearTimeout(giveUp);
            // loadVideoById both loads and starts. cueVideoByUrl only parks the video at
            // "cued" and the playVideo sent right after it never lands.
            e.target.loadVideoById({ videoId: embed.videoId, startSeconds: Math.max(0, start), endSeconds: Math.max(0, start) + Math.max(1, seconds) });
          },
          onError: () => setDead(true),
        },
      });
    }).catch(() => {
      if (!stopped) setDead(true);
    });
    return () => {
      stopped = true;
      clearTimeout(giveUp);
      player?.destroy?.();
    };
  }, [embed, seconds, start]);

  useEffect(() => {
    if (dead) onFail?.();
  }, [dead, onFail]);

  if (!embed || dead) return null;
  // A direct video file plays in our own player, so it keeps its sound. Embedded players
  // (TikTok, Instagram) force themselves mute no matter what we ask.
  if (embed.kind === "video") {
    return (
      <video
        className="ov-media"
        src={`${embed.src}#t=${Math.max(0, start)}`}
        autoPlay
        playsInline
        onError={() => setDead(true)}
      />
    );
  }
  if (embed.kind === "image") return <img className="ov-media" src={embed.src} alt="" />;
  if (embed.kind === "youtube") return <div ref={box} className={"ov-media" + (embed.shorts ? " shorts" : "")} />;
  return (
    <iframe
      className="ov-media"
      src={embed.src}
      title="Media share"
      allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
      referrerPolicy="strict-origin-when-cross-origin"
    />
  );
}

// One donation at a time: who sent it, how much, and their message. When the server attached
// a spoken version (TTS), it is read first; a media share starts once the reading is done.
export function DonateWidget({ item, bus, preview }) {
  const { duration = 6, mediaRate = 200, mediaMax = 60, styleId = "", tts = true } = item.props;
  const style = useDonationStyle(styleId);
  const [current, setCurrent] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const [mediaOk, setMediaOk] = useState(true);
  const [mediaGo, setMediaGo] = useState(true);
  const queue = useRef([]);
  const timer = useRef(null);
  const audio = useRef(null);

  useEffect(() => {
    const gate = {}; // this widget's hold on donationGate
    const clear = () => {
      clearTimeout(timer.current);
      timer.current = null;
      if (audio.current) {
        audio.current.onended = audio.current.onerror = null;
        audio.current.pause();
        audio.current.removeAttribute("src");
        audio.current.load(); // drop the buffered file
        audio.current = null;
      }
    };
    const leaveAfter = (ms) => {
      timer.current = setTimeout(() => {
        setLeaving(true);
        timer.current = setTimeout(showNext, 350);
      }, Math.max(500, ms));
    };
    const showNext = () => {
      clear();
      const next = queue.current.shift();
      setLeaving(false);
      donationGate.set(gate, Boolean(next));
      if (!next) {
        setCurrent(null);
        return;
      }
      // A media share plays for as long as the donation pays for, at mediaRate per second.
      const seconds = next.mediaUrl
        ? Math.min(mediaMax, Math.max(1, Math.floor((Number(next.amount) || 0) / Math.max(1, mediaRate))))
        : duration;
      const started = Date.now();
      setCurrent({ ...next, key: next.id + ":" + started, seconds });
      if (!(tts && next.tts)) {
        setMediaGo(true);
        leaveAfter(seconds * 1000);
        return;
      }
      setMediaGo(false);
      const a = new Audio(next.tts);
      audio.current = a;
      a.volume = Math.min(1, Math.max(0, (Number(next.ttsVolume) || 100) / 100));
      let done = false;
      const finish = () => {
        if (done || audio.current !== a) return;
        done = true;
        clearTimeout(timer.current);
        setMediaGo(true);
        // a media share gets its full time after the reading; a plain card stays at least `duration`
        leaveAfter(next.mediaUrl ? seconds * 1000 : Math.max(1500, duration * 1000 - (Date.now() - started)));
      };
      a.onended = finish;
      a.onerror = finish;
      a.play().catch(finish); // blocked autoplay: skip the reading rather than stall the queue
      timer.current = setTimeout(finish, 45000); // a reading never holds the queue forever
    };
    const off = bus.on((ev) => {
      if (ev.type !== "donation") return;
      donationGate.set(gate, true);
      queue.current.push({ ...ev });
      if (queue.current.length > 30) queue.current.shift();
      if (!timer.current) showNext();
    });
    return () => {
      off();
      clear();
      queue.current = [];
      setCurrent(null);
      setLeaving(false);
      donationGate.set(gate, false);
    };
  }, [bus, duration, mediaRate, mediaMax, tts]);

  const ev = current || (preview ? { ...SAMPLE_DONATION, key: "sample" } : null);
  useEffect(() => setMediaOk(true), [ev?.key]);
  if (!ev) return null;
  const hasMedia = Boolean(ev.mediaUrl) && mediaOk;
  const mode = hasMedia ? style.media : style.text;
  let media = null;
  if (hasMedia) {
    media = mediaGo
      ? <MediaShare type={ev.mediaType} url={ev.mediaUrl} seconds={ev.seconds} start={ev.start} onFail={() => setMediaOk(false)} />
      : <div className="dn-media-wait" aria-hidden />;
  }
  return <FittedDonation key={ev.key} width={item.w} height={item.h} mode={mode} ev={ev} leaving={leaving} media={media} />;
}

const SAMPLE_COMMENT = { id: "sample", name: "budi_gaming", text: "Halo bang, semangat live hari ini!" };

// Reads live comments aloud: an MP3 made by ElevenLabs, or the browser's own speech (free).
// At most three wait; anything older than 30 s is dropped so the reading never lags the chat.
export function CommentWidget({ item, bus, preview }) {
  const { caption = true, captionSec = 6 } = item.props;
  const [shown, setShown] = useState(null);

  useEffect(() => {
    const queue = [];
    let playing = null; // { token, stop }
    let hide = null;
    let alive = true;
    const synth = typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
    synth?.getVoices(); // starts loading the voice list
    const indonesian = () => {
      const vs = synth?.getVoices() || [];
      const id = vs.filter((v) => /^id([-_]|$)/i.test(v.lang));
      return id.find((v) => /natural|online|google/i.test(v.name)) || id[0] || null;
    };
    const stop = () => {
      if (playing) playing.stop();
      playing = null;
    };
    const next = () => {
      if (!alive || playing || donationGate.busy) return;
      let c = queue.shift();
      while (c && Date.now() - c.got > 30000) c = queue.shift();
      if (!c) return;
      const token = {};
      let safety = null;
      const done = () => {
        if (!playing || playing.token !== token) return;
        clearTimeout(safety);
        playing = null;
        setTimeout(next, 400);
      };
      if (caption) {
        clearTimeout(hide);
        setShown({ ...c, key: c.id + ":" + c.got });
        hide = setTimeout(() => setShown(null), Math.max(2, captionSec) * 1000);
      }
      const volume = Math.min(1, Math.max(0, (Number(c.volume) || 80) / 100));
      if (c.engine === "elevenlabs" && c.tts) {
        const a = new Audio(c.tts);
        a.volume = volume;
        playing = {
          token,
          stop: () => {
            clearTimeout(safety);
            a.onended = a.onerror = null;
            a.pause();
            a.removeAttribute("src");
            a.load();
          },
        };
        a.onended = a.onerror = done;
        a.play().catch(done);
      } else if (synth && c.speak) {
        const u = new SpeechSynthesisUtterance(c.speak);
        u.lang = "id-ID";
        const v = indonesian();
        if (v) u.voice = v;
        u.rate = Math.min(2, Math.max(0.5, (Number(c.rate) || 100) / 100));
        u.volume = volume;
        playing = {
          token,
          stop: () => {
            clearTimeout(safety);
            u.onend = u.onerror = null;
            synth.cancel();
          },
        };
        let started = false;
        u.onstart = () => {
          started = true;
        };
        u.onend = u.onerror = done;
        synth.cancel(); // a stuck earlier utterance would block this one
        synth.speak(u);
        // some browser sources never start speaking (no voice, muted engine): move on quickly
        // instead of holding the queue for the full safety time
        const wd = setTimeout(() => {
          if (!started && playing?.token === token) {
            playing?.stop();
            done();
          }
        }, 3000);
        const stopSpeech = playing.stop;
        playing.stop = () => {
          clearTimeout(wd);
          stopSpeech();
        };
      } else {
        playing = { token, stop: () => clearTimeout(safety) };
        safety = setTimeout(done, Math.max(2, captionSec) * 1000);
        return;
      }
      safety = setTimeout(() => {
        const p = playing;
        if (p && p.token === token) {
          p.stop();
          playing = null;
          next();
        }
      }, 30000);
    };
    const offBus = bus.on((ev) => {
      if (ev.type !== "comment") return;
      queue.push({ ...ev, got: Date.now() });
      while (queue.length > 3) queue.shift();
      next();
    });
    const onGate = (busy) => {
      if (busy) {
        stop(); // a donation cuts the comment short
        clearTimeout(hide);
        setShown(null);
      } else next();
    };
    donationGate.subs.add(onGate);
    return () => {
      alive = false;
      offBus();
      donationGate.subs.delete(onGate);
      stop();
      clearTimeout(hide);
      setShown(null);
    };
  }, [bus, caption, captionSec]);

  const c = shown || (preview ? { ...SAMPLE_COMMENT, key: "sample" } : null);
  if (!c || !caption) {
    return preview ? <div className="cm-ghost"><MessageCircle size={28} /> Suara komentar (tidak terlihat di live)</div> : null;
  }
  return (
    <div className="cm-wrap" key={c.key}>
      <div className="cm-bubble">
        <b>{c.name}</b>
        <span>{c.text}</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ gift list
//
// The streamer's gift rules (Interaksi gift), as {giftId, gift, action, actionLabel, value, unit}.
// The overlay page gets them with its layout; the editor loads them itself.
export const GiftListContext = createContext([]);

const SAMPLE_LIST = SAMPLE_GIFTS.map(({ giftId, gift, action, actionLabel, value, unit }) => ({ giftId, gift, action, actionLabel, value, unit }));

export function GiftListWidget({ item, preview, catalog }) {
  const { title = "", perPage = 5, pageSec = 8, sort = "cheap", showCoins = true } = item.props;
  const list = useContext(GiftListContext);
  const source = list.length ? list : preview ? SAMPLE_LIST : list;
  const rows = useMemo(() => {
    const coins = (e) => catalog?.byId.get(e.giftId)?.coins ?? 0;
    const out = source.map((e) => ({ ...e, coins: coins(e) }));
    out.sort((a, b) => (sort === "dear" ? b.coins - a.coins : a.coins - b.coins) || a.gift.localeCompare(b.gift));
    return out;
  }, [source, catalog, sort]);

  const per = Math.max(1, perPage);
  const pages = Math.max(1, Math.ceil(rows.length / per));
  const [page, setPage] = useState(0);
  useEffect(() => {
    setPage(0);
    if (pages < 2) return undefined;
    const t = setInterval(() => setPage((p) => (p + 1) % pages), Math.max(3, pageSec) * 1000);
    return () => clearInterval(t);
  }, [pages, pageSec]);

  if (!rows.length) return null;
  const head = title ? 84 : 0;
  const s = Math.min(item.w / 620, (item.h - head * Math.min(1, item.w / 620)) / (per * 76 + (pages > 1 ? 28 : 0)));
  const shown = rows.slice((page % pages) * per, (page % pages) * per + per);
  return (
    <div className="ov-glist" style={{ "--s": Math.max(0.2, s), "--hs": Math.min(1, item.w / 620) }}>
      {title && <div className="ov-glist-title">{title}</div>}
      <div key={page} className="ov-glist-rows">
        {shown.map((e) => {
          const effect = describeEffect({ ...e, amount: 1 });
          return (
            <div key={e.giftId} className="ov-glist-row">
              <GiftIcon className="ov-glist-img" src={giftImage(catalog, e)} />
              <span className="ov-glist-name">
                <b>{e.gift}</b>
                {showCoins && e.coins > 0 && <em>🪙 {dots(e.coins)}</em>}
              </span>
              <span className="ov-glist-effect">{effect || e.actionLabel}</span>
            </div>
          );
        })}
      </div>
      {pages > 1 && (
        <div className="ov-glist-dots">
          {Array.from({ length: pages }, (_, i) => <i key={i} className={i === page % pages ? "on" : ""} />)}
        </div>
      )}
    </div>
  );
}

const RENDER = { gifts: GiftListWidget, alert: AlertWidget, feed: FeedWidget, image: ImageWidget, text: TextWidget, win: WinWidget, jail: JailWidget, donate: DonateWidget, comments: CommentWidget };

export function Widget(props) {
  const C = RENDER[props.item.type];
  return C ? <C {...props} /> : null;
}
