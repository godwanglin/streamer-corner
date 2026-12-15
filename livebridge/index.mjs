// TikTok LIVE reader for the streamer panel. The Go server starts this process and talks to it
// over stdin/stdout, one JSON object per line:
//   in : {"op":"watch","account":1,"user":"name"}   {"op":"unwatch","account":1}
//   out: {"account":1,"type":"status","state":"connecting|live|offline|error","detail":"..."}
//        {"account":1,"type":"chat|gift|like|follow|share|viewers", ...}
// Nothing is written to disk. Diagnostics go to stderr.

import { createInterface } from "node:readline";
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from "tiktok-live-connector";
import { CLOSE, eulerUrl, framesOf, hideKey } from "./euler.mjs";

const watches = new Map(); // account -> { user, conn, timer, check, tries, stopped }

// TikTok answers DEVICE_BLOCKED when it decides this server connects too often. That is about
// this machine, not one streamer, so every account waits it out together, longer each time.
let blockedUntil = Number(process.env.LIVEBRIDGE_BLOCKED_UNTIL) || 0;
let blocks = 0;
const BLOCK_WAIT = [10, 20, 30].map((m) => m * 60000);
const OFFLINE_WAIT = [60000, 120000, 180000, 300000]; // not live: how long until the next look
// The sign server (Euler Stream) has a daily quota; when it says "enough", stop asking for a while.
const LIMIT_WAIT = 30 * 60000;
const SIGN_KEY = process.env.LIVEBRIDGE_SIGN_KEY || "";
let pauseReason = process.env.LIVEBRIDGE_PAUSE_REASON === "limited" ? "limited" : "blocked";
// "euler": Euler Stream connects to TikTok and relays the events (TikTok never sees this server);
// otherwise this server connects itself, with Euler only signing the URL.
const VIA_EULER = process.env.LIVEBRIDGE_MODE === "euler" && SIGN_KEY !== "";
// When Euler's WebSocket service fails (refuses us, its connection limit, can't reach the room),
// every account reads the direct way for a while, then tries Euler again.
const EULER_FALLBACK = 30 * 60000;
const EULER_MAX_FAILS = 3; // failed connects in a row before falling back
let eulerDownUntil = 0;
let eulerFails = 0;
let eulerBackTimer = null;
const useEuler = () => VIA_EULER && Date.now() >= eulerDownUntil;

// the error itself or anything it wraps
const chain = (e) => {
  const out = [];
  for (let x = e, i = 0; x && i < 5; x = x.cause || x.exception || x.errors?.[0], i++) out.push(x);
  return out;
};
const isRateLimited = (e) =>
  chain(e).some((x) => x?.constructor?.name === "SignatureRateLimitError" || /rate.?limit|too many requests|\b429\b|\b402\b|quota/i.test(String(x?.message || "")));

// Likes and viewer counts are dropped while the server is behind reading us, so a busy live
// never piles up memory here; chats, gifts and statuses always go through.
const DROPPABLE = new Set(["like", "viewers", "join"]);
const send = (obj) => {
  if (DROPPABLE.has(obj.type) && process.stdout.writableNeedDrain) return;
  try {
    process.stdout.write(JSON.stringify(obj) + "\n");
  } catch {
    /* parent gone: the stdin close handler exits */
  }
};
process.stdout.on("error", () => process.exit(0)); // the server closed the pipe: nothing to report to
const str = (v, n = 200) => (typeof v === "string" ? v.slice(0, n) : v == null ? "" : String(v).slice(0, n));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const firstUrl = (img) => {
  const u = img?.urlList?.[0] || img?.url?.[0] || "";
  return typeof u === "string" && u.startsWith("https://") ? u.slice(0, 600) : "";
};
const who = (u) => ({
  uid: str(u?.id || u?.userId, 30),
  handle: str(u?.displayId || u?.uniqueId, 40),
  name: str(u?.nickname, 60),
  avatar: firstUrl(u?.avatarThumb),
});

function status(account, state, detail = "") {
  send({ account, type: "status", state, detail: str(detail, 200) });
}
// something worth a line in the admin history (no names: room ids are cut to their last digits)
const note = (account, text) => send({ account, type: "note", detail: str(text, 200) });
const tail = (id) => (id ? "..." + String(id).slice(-6) : "?");

// Which room is the streamer live in right now? The connector looks at the profile's HTML first,
// and TikTok sometimes serves that from a cache that still names the previous broadcast, so the
// reader sat in an old, silent room. The api-live answer is current. One small request: not a
// websocket and not a signed call. Returns { roomId, live } with live null when unclear.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
async function lookRoom(user) {
  const r = await fetch(`https://www.tiktok.com/api-live/user/room/?aid=1988&uniqueId=${encodeURIComponent(user)}&sourceType=54`, {
    headers: { "user-agent": UA, accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`room lookup ${r.status}`);
  const d = await r.json();
  const st = num(d?.data?.liveRoom?.status);
  return { roomId: str(d?.data?.user?.roomId, 30), live: st === 2 ? true : st === 4 ? false : null };
}

// While reading, look again every few minutes: a new broadcast (another room) or one TikTok says
// has ended means this connection is stale, so drop it and connect afresh.
const ROOM_CHECK = 4 * 60000;
function checkRoom(account, w, conn, roomId) {
  clearTimeout(w.check);
  w.check = setTimeout(async () => {
    if (w.conn !== conn || w.stopped) return;
    let look = null;
    try { look = await lookRoom(w.user); } catch { /* unclear: keep reading, look again later */ }
    if (w.conn !== conn || w.stopped) return;
    if (look?.live === false) {
      note(account, `TikTok bilang live di room ${tail(roomId)} sudah selesai: lepas dan cek ulang`);
    } else if (look?.live && look.roomId && roomId && look.roomId !== roomId) {
      note(account, `live baru di room ${tail(look.roomId)}, pembaca masih di room lama ${tail(roomId)}: pindah`);
    } else {
      checkRoom(account, w, conn, roomId);
      return;
    }
    w.conn = null; // the DISCONNECTED handler leaves this one to us
    try { conn.disconnect(); } catch { /* already closed */ }
    w.tries = 0;
    status(account, "connecting", "");
    schedule(account, w, 3000 + Math.floor(Math.random() * 3000));
  }, ROOM_CHECK + Math.floor(Math.random() * 60000));
}

function schedule(account, w, ms) {
  clearTimeout(w.timer);
  w.timer = setTimeout(() => connect(account), ms);
}

async function connect(account) {
  const w = watches.get(account);
  if (!w || w.stopped) return;
  // a TikTok device block is about this server's own connections: Euler's are not affected
  if (Date.now() < blockedUntil && !(pauseReason === "blocked" && useEuler())) {
    status(account, pauseReason, String(blockedUntil));
    schedule(account, w, blockedUntil - Date.now() + Math.floor(Math.random() * 5000));
    return;
  }
  status(account, "connecting");
  let look = null;
  try { look = await lookRoom(w.user); } catch { /* the connector looks it up itself */ }
  if (w.stopped || watches.get(account) !== w) return;
  if (look?.live === false) {
    // not live: no need to open (and sign) a connection at all
    status(account, "offline", "");
    w.offline = (w.offline || 0) + 1;
    schedule(account, w, OFFLINE_WAIT[Math.min(w.offline - 1, OFFLINE_WAIT.length - 1)] + Math.floor(Math.random() * 30000));
    return;
  }
  if (useEuler()) {
    w.via = "euler";
    connectEuler(account, w, look);
    return;
  }
  w.via = "direct";
  const conn = new TikTokLiveConnection(w.user, {
    enableExtendedGiftInfo: false,
    processInitialData: false,
    ...(SIGN_KEY ? { signApiKey: SIGN_KEY } : {}),
  });
  w.conn = conn;
  const ev = (type, data) => send({ account, type, at: Date.now(), ...data });

  conn.on(WebcastEvent.CHAT, (d) => ev("chat", { ...who(d.user), text: str(d.content || d.comment, 300) }));
  conn.on(WebcastEvent.GIFT, (d) => {
    const g = d.gift || {};
    ev("gift", {
      ...who(d.user),
      giftId: num(d.giftId || g.id),
      gift: str(g.name || d.giftDetails?.giftName, 60),
      image: firstUrl(g.image || g.icon),
      diamonds: num(g.diamondCount),
      count: Math.max(1, num(d.repeatCount)),
      streak: num(g.type) === 1, // combo gifts send updates while the viewer taps
      done: num(g.type) !== 1 || num(d.repeatEnd) === 1,
      group: str(d.groupId, 30),
      msg: str(d.common?.msgId, 30),
    });
  });
  conn.on(WebcastEvent.LIKE, (d) => ev("like", { ...who(d.user), count: num(d.likeCount ?? d.count), total: num(d.totalLikeCount ?? d.total) }));
  conn.on(WebcastEvent.FOLLOW, (d) => ev("follow", who(d.user)));
  conn.on(WebcastEvent.SHARE, (d) => ev("share", who(d.user)));
  // only for the live triggers (Interaksi gift): a viewer came in, subscribed, sent an emote
  conn.on(WebcastEvent.MEMBER, (d) => ev("join", who(d.user)));
  conn.on(WebcastEvent.SUB_NOTIFY, (d) => ev("subscribe", who(d.user)));
  conn.on(WebcastEvent.EMOTE, (d) => ev("emote", who(d.user)));
  conn.on(WebcastEvent.ROOM_USER, (d) => ev("viewers", { viewers: num(d.total ?? d.viewerCount) }));
  conn.on(WebcastEvent.STREAM_END, () => {
    clearTimeout(w.check);
    status(account, "offline", "live selesai");
    try { conn.disconnect(); } catch { /* already closed */ }
  });
  conn.on(ControlEvent.DISCONNECTED, () => {
    if (w.conn !== conn || w.stopped) return;
    w.conn = null;
    clearTimeout(w.check);
    // live ended or the socket dropped: check again soon, slower when it keeps dropping right
    // after connecting (hammering TikTok with reconnects is what gets a device blocked)
    if (Date.now() - (w.upAt || 0) > 60000) w.tries = 0;
    w.tries++;
    status(account, "connecting", "");
    schedule(account, w, Math.min(120000, 10000 * w.tries) + Math.floor(Math.random() * 3000));
  });
  conn.on(ControlEvent.ERROR, (e) => process.stderr.write(`livebridge ${account}: ${str(e?.message || e?.info || e, 200)}\n`));

  try {
    // a connect that never answers would leave this account waiting forever
    let watchdog;
    const state = await Promise.race([
      conn.connect(look?.live && look.roomId ? look.roomId : undefined),
      new Promise((_, reject) => {
        watchdog = setTimeout(() => reject(new Error("connect timeout")), 60000);
      }),
    ]).finally(() => clearTimeout(watchdog));
    if (w.stopped || w.conn !== conn) {
      conn.disconnect();
      return;
    }
    // tries is only cleared once the connection has held a while (see DISCONNECTED)
    w.upAt = Date.now();
    w.offline = 0;
    blocks = 0;
    const roomId = str(state?.roomId || look?.roomId, 30);
    status(account, "live", roomId);
    checkRoom(account, w, conn, roomId);
  } catch (e) {
    if (w.conn === conn) w.conn = null;
    try { conn.disconnect(); } catch { /* never connected */ }
    if (w.stopped) return;
    w.tries++;
    const msg = str(e?.message || e, 300);
    if (isRateLimited(e)) {
      const hinted = Number(chain(e).find((x) => x?.retryAfter)?.retryAfter) || 0; // seconds, when the server says
      blockedUntil = Math.max(blockedUntil, Date.now() + Math.max(LIMIT_WAIT, Math.min(hinted * 1000, 6 * 3600000)));
      pauseReason = "limited";
      process.stderr.write(`livebridge: kuota/rate limit sign server, jeda sampai ${new Date(blockedUntil).toLocaleTimeString()}
`);
      status(account, "limited", String(blockedUntil));
      schedule(account, w, blockedUntil - Date.now() + Math.floor(Math.random() * 5000));
      return;
    }
    if (/DEVICE_BLOCKED/i.test(msg)) {
      blockedUntil = Math.max(blockedUntil, Date.now() + BLOCK_WAIT[Math.min(blocks, BLOCK_WAIT.length - 1)]);
      blocks++;
      pauseReason = "blocked";
      process.stderr.write(`livebridge: TikTok DEVICE_BLOCKED, jeda sampai ${new Date(blockedUntil).toLocaleTimeString()}
`);
      status(account, "blocked", String(blockedUntil));
      schedule(account, w, blockedUntil - Date.now() + Math.floor(Math.random() * 5000));
      return;
    }
    // "not live" is often wrapped in a generic "Error while connecting": look through the chain
    const offline = chain(e).some((x) => x?.constructor?.name === "UserOfflineError" ||
      /offline|not.*live|isn't online|UserOffline|LIVE has ended/i.test(String(x?.message || "")));
    status(account, offline ? "offline" : "error", offline ? "" : msg);
    // Every look costs a request to TikTok from this server, and asking too often is what gets
    // the device blocked. Not live: 1, 2, 3, then every 5 minutes (+ up to 30 s at random).
    // Errors: 30 s doubling up to 10 minutes.
    let wait;
    if (offline) {
      w.offline = (w.offline || 0) + 1;
      wait = OFFLINE_WAIT[Math.min(w.offline - 1, OFFLINE_WAIT.length - 1)];
    } else {
      wait = Math.min(600000, 30000 * 2 ** Math.min(w.tries - 1, 5));
    }
    schedule(account, w, wait + Math.floor(Math.random() * 30000));
  }
}

// ---------------------------------------------------------------- via Euler Stream

// Euler did not work for this connect. Hard refusals switch to the direct way at once, others
// after a few in a row. Returns true when the account should now connect directly.
function eulerFailed(account, why, hard) {
  eulerFails++;
  if (!hard && eulerFails < EULER_MAX_FAILS) return false;
  eulerFails = 0;
  eulerDownUntil = Date.now() + EULER_FALLBACK;
  const until = new Date(eulerDownUntil).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
  process.stderr.write(`livebridge: Euler bermasalah (${why}), pakai jalur langsung sampai ${until}\n`);
  for (const a of watches.keys()) note(a, `Euler bermasalah (${why}): pakai jalur langsung sampai ${until}`);
  clearTimeout(eulerBackTimer);
  eulerBackTimer = setTimeout(backToEuler, EULER_FALLBACK + 1000);
  return true;
}

// The fallback time is over: readers on the direct way move back to Euler (one by one, a few
// seconds apart); those not connected now use Euler on their next try anyway.
function backToEuler() {
  if (!useEuler()) return;
  let n = 0;
  for (const [account, w] of watches) {
    if (w.via !== "direct" || !w.conn || w.stopped) continue;
    const conn = w.conn;
    w.conn = null; // the DISCONNECTED handler leaves this one to us
    clearTimeout(w.check);
    try { conn.disconnect(); } catch { /* already closed */ }
    note(account, "kembali ke Euler");
    status(account, "connecting", "");
    w.tries = 0;
    schedule(account, w, 2000 + 4000 * n++ + Math.floor(Math.random() * 2000));
  }
}

function connectEuler(account, w, look) {
  let ws;
  try {
    ws = new WebSocket(eulerUrl(w.user, SIGN_KEY));
  } catch (e) {
    process.stderr.write(`livebridge ${account} euler: ${hideKey(str(e?.message || e), SIGN_KEY)}\n`);
    schedule(account, w, eulerFailed(account, "tidak bisa membuka koneksi", false) ? 2000 : 30000 + Math.floor(Math.random() * 10000));
    return;
  }
  const conn = { disconnect: () => { try { ws.close(1000); } catch { /* closed */ } } };
  w.conn = conn;
  const ev = (type, data) => send({ account, type, at: Date.now(), ...data });
  let live = false;
  let roomId = str(look?.roomId, 30);
  const seen = new Set(); // message types of this connection (names only), logged once
  const goLive = (id) => {
    if (live || w.conn !== conn) return;
    live = true;
    eulerFails = 0;
    if (id) roomId = str(id, 30);
    w.upAt = Date.now();
    w.offline = 0;
    status(account, "live", roomId);
    setTimeout(() => {
      if (seen.size) process.stderr.write(`livebridge ${account} euler: ${[...seen].slice(0, 30).join(" ")}\n`);
    }, 60000);
  };
  const watchdog = setTimeout(() => {
    if (!live && w.conn === conn) {
      process.stderr.write(`livebridge ${account} euler: tidak tersambung dalam 60 detik\n`);
      conn.disconnect();
    }
  }, 60000);

  ws.addEventListener("message", (m) => {
    if (w.conn !== conn) return;
    for (const msg of framesOf(m.data)) {
      const t = msg?.type;
      const d = msg?.data || {};
      if (typeof t !== "string") continue;
      if (!seen.has(t)) {
        seen.add(t);
        // after the first minute's summary, each new kind of message once (names only)
        if (live && Date.now() - w.upAt > 60000) process.stderr.write(`livebridge ${account} euler: baru ${str(t, 60)}\n`);
      }
      switch (t) {
        case "room.status":
          if (d.state === "connected") goLive(d.roomId);
          else if (d.state === "offline" || d.state === "ended") status(account, "offline", d.state === "ended" ? "live selesai" : "");
          break;
        case "tiktok.connect":
          goLive();
          break;
        case "WebcastChatMessage":
          goLive();
          ev("chat", { ...who(d.user), text: str(d.comment || d.content, 300) });
          break;
        case "WebcastGiftMessage": {
          goLive();
          const g = d.giftDetails || d.gift || {};
          const kind = num(g.giftType ?? g.type);
          ev("gift", {
            ...who(d.user),
            giftId: num(d.giftId || g.id),
            gift: str(g.giftName || g.name, 60),
            image: firstUrl(g.giftImage || g.image || g.icon),
            diamonds: num(g.diamondCount),
            count: Math.max(1, num(d.repeatCount)),
            streak: kind === 1,
            done: kind !== 1 || num(d.repeatEnd) === 1,
            group: str(d.groupId, 30),
            msg: str(d.common?.msgId, 30),
          });
          break;
        }
        case "WebcastLikeMessage":
          goLive();
          ev("like", { ...who(d.user), count: num(d.likeCount), total: num(d.totalLikeCount) });
          break;
        case "WebcastSocialMessage": {
          // Euler sends the kind as displayType (pm_main_follow_message…, pm_mt_guidance_share…);
          // the action number is the fallback: 1 follow, 3 share
          const key = String(d.common?.displayText?.key || d.common?.displayText?.displayType || "");
          const act = num(d.action);
          const kind = key.includes("follow") ? "follow" : key.includes("share") ? "share" : act === 1 ? "follow" : act === 3 ? "share" : "";
          if (kind) ev(kind, who(d.user));
          break;
        }
        case "WebcastMemberMessage":
          ev("join", who(d.user));
          break;
        case "WebcastSubNotifyMessage":
          ev("subscribe", who(d.user));
          break;
        case "WebcastEmoteChatMessage":
          ev("emote", who(d.user));
          break;
        case "WebcastRoomUserSeqMessage":
          goLive();
          // viewerCount: watching now; totalUser: everyone who came in since the live started
          ev("viewers", { viewers: num(d.viewerCount ?? d.total ?? d.totalUser) });
          break;
        case "WebcastControlMessage":
          if (num(d.action) === 3) status(account, "offline", "live selesai"); // the close follows
          break;
        default:
      }
    }
  });

  ws.addEventListener("error", () => { /* the close event says what happened */ });
  ws.addEventListener("close", (e) => {
    clearTimeout(watchdog);
    if (w.conn !== conn || w.stopped) return;
    w.conn = null;
    const code = num(e?.code);
    const why = hideKey(str(e?.reason, 160), SIGN_KEY);
    let wait;
    if (code === CLOSE.NOT_LIVE || code === CLOSE.STREAM_END) {
      status(account, "offline", code === CLOSE.STREAM_END ? "live selesai" : "");
      w.offline = (w.offline || 0) + 1;
      wait = OFFLINE_WAIT[Math.min(w.offline - 1, OFFLINE_WAIT.length - 1)];
    } else {
      const hard = code === CLOSE.TOO_MANY || code === CLOSE.BAD_AUTH || code === CLOSE.NO_PERMISSION || code === CLOSE.BAD_OPTIONS;
      if (hard || !live) {
        // Euler refused us, or never got us into the room: count it, maybe read directly instead
        process.stderr.write(`livebridge ${account} euler: tutup ${code} ${why}\n`);
        const label = hard ? `ditolak, kode ${code}` : `gagal tersambung, kode ${code}`;
        status(account, "connecting", "");
        wait = eulerFailed(account, label, hard) ? 2000 : Math.min(120000, 15000 * Math.max(1, eulerFails));
      } else {
        // dropped while reading (max lifetime, TikTok closed it, no messages...): connect again,
        // slower when it keeps dropping right after connecting
        if (Date.now() - (w.upAt || 0) > 60000) w.tries = 0;
        w.tries++;
        status(account, "connecting", "");
        wait = Math.min(120000, 10000 * w.tries);
      }
    }
    schedule(account, w, wait + Math.floor(Math.random() * 5000));
  });
}

function watch(account, user) {
  const old = watches.get(account);
  if (old && old.user === user && !old.stopped) return;
  if (old) unwatch(account);
  const w = { user, conn: null, timer: null, tries: 0, offline: 0, stopped: false };
  watches.set(account, w);
  connect(account);
}

function unwatch(account) {
  const w = watches.get(account);
  if (!w) return;
  w.stopped = true;
  clearTimeout(w.timer);
  clearTimeout(w.check);
  try { w.conn?.disconnect(); } catch { /* already closed */ }
  w.conn = null;
  watches.delete(account);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  const account = num(m?.account);
  if (!account) return;
  if (m.op === "watch" && typeof m.user === "string" && /^[A-Za-z0-9._]{2,30}$/.test(m.user)) watch(account, m.user.toLowerCase());
  else if (m.op === "unwatch") unwatch(account);
});
// the Go server went away: stop everything
rl.on("close", () => {
  for (const a of [...watches.keys()]) unwatch(a);
  process.exit(0);
});
process.on("unhandledRejection", (e) => process.stderr.write(`livebridge: ${str(e?.message || e, 200)}\n`));
process.on("uncaughtException", (e) => {
  // a library bug must not leave a half-working reader: log it and exit, the server restarts us
  process.stderr.write(`livebridge crash: ${str(e?.message || e, 200)}\n`);
  process.exit(1);
});
