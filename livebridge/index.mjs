// TikTok LIVE reader for the streamer panel. The Go server starts this process and talks to it
// over stdin/stdout, one JSON object per line:
//   in : {"op":"watch","account":1,"user":"name"}   {"op":"unwatch","account":1}
//   out: {"account":1,"type":"status","state":"connecting|live|offline|error","detail":"..."}
//        {"account":1,"type":"chat|gift|like|follow|share|viewers", ...}
// Nothing is written to disk. Diagnostics go to stderr.

import { createInterface } from "node:readline";
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from "tiktok-live-connector";

const watches = new Map(); // account -> { user, conn, timer, tries, stopped }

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

function schedule(account, w, ms) {
  clearTimeout(w.timer);
  w.timer = setTimeout(() => connect(account), ms);
}

async function connect(account) {
  const w = watches.get(account);
  if (!w || w.stopped) return;
  if (Date.now() < blockedUntil) {
    status(account, pauseReason, String(blockedUntil));
    schedule(account, w, blockedUntil - Date.now() + Math.floor(Math.random() * 5000));
    return;
  }
  status(account, "connecting");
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
    status(account, "offline", "live selesai");
    try { conn.disconnect(); } catch { /* already closed */ }
  });
  conn.on(ControlEvent.DISCONNECTED, () => {
    if (w.conn !== conn || w.stopped) return;
    w.conn = null;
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
      conn.connect(),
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
    status(account, "live", str(state?.roomId, 30));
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
