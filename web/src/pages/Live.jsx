import { useEffect, useMemo, useState } from "react";
import { Eye, Gamepad2, Gem, Gift, Heart, MessageCircle, Share2, UserPlus } from "lucide-react";
import { Link } from "react-router-dom";

const KEEP = 200; // per column, newest first
const EMPTY = { chat: [], gift: [], like: [], social: [] };
const fmt = (n) => Number(n || 0).toLocaleString("id-ID");
const time = (ms) => (ms ? new Date(ms).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");

const STATE = {
  connecting: ["wait", "Menyambung ke live…"],
  live: ["live", "LIVE, terbaca"],
  offline: ["off", "Tidak sedang live"],
  error: ["off", "Gagal tersambung, dicoba lagi otomatis"],
  blocked: ["off", "Ditahan TikTok sementara"],
  limited: ["off", "Kuota penyambung habis sementara"],
  stopped: ["off", "Berhenti"],
  unavailable: ["off", "Pembaca live belum siap di server"],
  nolink: ["off", "Username TikTok belum diisi"],
};

// Long-polls /api/streamer/live: the server answers as soon as something new happens.
// Stops when the page is closed; the server stops reading TikTok shortly after.
function useLiveFeed() {
  const [snap, setSnap] = useState(null);
  const [lists, setLists] = useState(EMPTY);

  useEffect(() => {
    let alive = true;
    let ctrl = null;
    let after = 0;
    let epoch = 0;
    let first = true; // the first request answers at once; later ones wait for news
    let replaceNext = true; // the next answer replaces the lists (first load, new broadcast)
    // fresh: arrived while the page was open (flashes); otherwise part of the catch-up batch
    const merge = (events, fresh, replace) => {
      if (!events.length && !replace) return;
      setLists((old) => {
        const next = replace ? { ...EMPTY } : { ...old };
        for (const raw of events) {
          const e = { ...raw, fresh, id: `${epoch}:${raw.seq}` };
          if (e.type === "gift") {
            // a combo gift arrives again and again while the viewer taps; keep one row per streak
            const key = e.streak && e.group ? `${epoch}:${e.uid}:${e.giftId}:${e.group}` : e.id;
            next.gift = [{ ...e, key }, ...next.gift.filter((g) => g.key !== key)].slice(0, KEEP);
          } else if (e.type === "chat") next.chat = [e, ...next.chat].slice(0, KEEP);
          else if (e.type === "like") next.like = [e, ...next.like].slice(0, KEEP);
          else next.social = [e, ...next.social].slice(0, 50);
        }
        return next;
      });
    };
    const loop = async () => {
      while (alive) {
        // keeps polling in a background tab too, so the server keeps reading the live
        ctrl = new AbortController();
        try {
          const res = await fetch(`/api/streamer/live?wait=${first ? 0 : 1}&after=${after}`, { credentials: "same-origin", signal: ctrl.signal });
          if (res.status === 401) {
            window.dispatchEvent(new Event("bv:unauthorized"));
            return;
          }
          if (!res.ok) throw new Error(String(res.status));
          const s = await res.json();
          if (!alive) return;
          if (s.epoch && s.epoch !== epoch) {
            // a new broadcast or a restarted server: read everything it has, replacing the old rows
            const wasSet = epoch !== 0;
            epoch = s.epoch;
            if (wasSet || after > 0) {
              after = 0;
              first = true;
              replaceNext = true;
              continue;
            }
          }
          merge(s.events || [], !first, replaceNext);
          first = replaceNext = false;
          after = Math.max(after, s.seq || 0);
          setSnap(s);
          if (s.state === "unavailable" || s.state === "nolink") await new Promise((r) => setTimeout(r, 15000));
          else if (!s.events?.length) await new Promise((r) => setTimeout(r, 400));
        } catch (e) {
          if (!alive || e.name === "AbortError") return;
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    };
    loop();
    return () => {
      alive = false;
      ctrl?.abort();
    };
  }, []);

  return { snap, lists };
}

// The "live for" clock ticks on its own, so the long lists around it are not redrawn every second.
function Elapsed({ since }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const dur = Math.max(0, Math.floor((now - since) / 1000));
  if (!dur) return null;
  const text = `${Math.floor(dur / 3600) ? Math.floor(dur / 3600) + "j " : ""}${Math.floor((dur % 3600) / 60)}m ${dur % 60}d`;
  return <div><span>⏱️ Terbaca</span><b>{text}</b></div>;
}

function Avatar({ src, name }) {
  const [bad, setBad] = useState(false);
  if (!src || bad) return <span className="lv-ava lv-ava-none">{(name || "?").slice(0, 1).toUpperCase()}</span>;
  return <img className="lv-ava" src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} />;
}

function Who({ e }) {
  return (
    <span className="lv-who" title={e.handle ? `@${e.handle}` : ""}>
      <b>{e.name || e.handle || "Penonton"}</b>
      {e.handle && <em>@{e.handle}</em>}
    </span>
  );
}

function Column({ title, count, empty, children }) {
  return (
    <section className="panel lv-col">
      <h2>{title} <span className="lv-count">{fmt(count)}</span></h2>
      <div className="lv-list">{children}{empty && <p className="lv-empty">{empty}</p>}</div>
    </section>
  );
}

export default function Live() {
  const { snap, lists } = useLiveFeed();
  const [filter, setFilter] = useState("");
  const [showSocial, setShowSocial] = useState(true);

  const top = snap?.top || [];
  const q = filter.trim().toLowerCase();
  const chats = useMemo(() => {
    const base = showSocial ? [...lists.chat, ...lists.social].sort((a, b) => b.seq - a.seq).slice(0, KEEP) : lists.chat;
    return q ? base.filter((e) => `${e.name} ${e.handle} ${e.text || ""}`.toLowerCase().includes(q)) : base;
  }, [lists.chat, lists.social, showSocial, q]);

  const [cls, label] = STATE[snap?.state] || ["wait", "Memuat…"];

  return (
    <>
      <header>
        <h1>Live TikTok</h1>
        <p>Komentar, gift, dan tap-tap layar (like) dari live kamu, langsung saat terjadi. Data hanya disimpan sementara di memori server.</p>
      </header>

      <section className="panel lv-head">
        <div className="lv-status">
          <span className={`presence ${cls}`}><i /> {label}</span>
          {snap?.user && (
            <a className="lv-user" href={`https://www.tiktok.com/@${encodeURIComponent(snap.user)}/live`} target="_blank" rel="noreferrer">@{snap.user}</a>
          )}
          {snap?.state === "blocked" ? (
            <span className="dim lv-detail">
              TikTok menolak koneksi dari server ini (DEVICE_BLOCKED) karena terlalu sering menyambung. Server menunggu dulu, lalu otomatis mencoba lagi sekitar pukul {time(Number(snap.detail))}. Live kamu sendiri tidak terpengaruh.
            </span>
          ) : snap?.state === "limited" ? (
            <span className="dim lv-detail">
              Layanan penyambung (Euler Stream) sedang membatasi permintaan, biasanya karena kuota harian habis. Server menunggu dulu, lalu otomatis mencoba lagi sekitar pukul {time(Number(snap.detail))}.
            </span>
          ) : (
            snap?.detail && snap.state !== "live" && <span className="dim lv-detail">{snap.detail}</span>
          )}
          {snap?.state === "nolink" && <Link to="/streamers/settings/account">Isi di Pengaturan → Akun game</Link>}
          {snap && snap.state !== "nolink" && snap.state !== "unavailable" && (
            snap.inGame ? (
              <span className="presence on" title="Gift dari live ini memicu interaksi di game"><i /> Di game · gift diteruskan</span>
            ) : (
              <span className="presence off" title="Masuk ke game supaya gift memicu interaksi"><i /> Tidak di game · gift hanya ditampilkan</span>
            )
          )}
        </div>
        <div className="lv-stats">
          <div><span><Eye size={14} aria-hidden /> Penonton</span><b>{fmt(snap?.viewers)}</b></div>
          <div><span><Heart size={14} aria-hidden /> Like</span><b>{fmt(snap?.likes)}</b></div>
          <div><span><Gift size={14} aria-hidden /> Gift</span><b>{fmt(snap?.gifts)}</b></div>
          <div><span><Gem size={14} aria-hidden /> Diamond</span><b>{fmt(snap?.diamonds)}</b></div>
          <div><span><MessageCircle size={14} aria-hidden /> Komentar</span><b>{fmt(snap?.comments)}</b></div>
          <div title="Gift yang diteruskan ke game untuk memicu interaksi"><span><Gamepad2 size={14} aria-hidden /> Ke game</span><b>{fmt(snap?.sent)}</b></div>
          {snap?.since > 0 && snap.state === "live" && <Elapsed since={snap.since} />}
        </div>
        <p className="dim lv-note">Angka gift, diamond, dan komentar dihitung sejak halaman ini mulai membaca live. Like memakai total dari TikTok. Gift diteruskan ke game hanya saat akun Roblox kamu sedang di server game, dan pembaca live otomatis menyala begitu kamu masuk game.</p>
      </section>

      <div className="lv-grid">
        <Column title={<><MessageCircle size={18} aria-hidden /> Komentar</>} count={lists.chat.length} empty={!chats.length && (q ? "Tidak ada yang cocok." : "Belum ada komentar.")}>
          <div className="lv-tools">
            <input value={filter} placeholder="Cari nama atau kata…" onChange={(e) => setFilter(e.target.value)} />
            <label className="toggle small"><input type="checkbox" checked={showSocial} onChange={(e) => setShowSocial(e.target.checked)} /><span>Follow & share</span></label>
          </div>
          {chats.map((e) =>
            e.type === "chat" ? (
              <div key={e.id} className="lv-row">
                <Avatar src={e.avatar} name={e.name} />
                <div className="lv-body"><Who e={e} /><p className="lv-text">{e.text || <i className="dim">(stiker)</i>}</p></div>
                <time>{time(e.at)}</time>
              </div>
            ) : (
              <div key={e.id} className="lv-row lv-social">
                <Avatar src={e.avatar} name={e.name} />
                <div className="lv-body"><Who e={e} /><p className="lv-text">{e.type === "follow" ? <><UserPlus size={14} aria-hidden /> mulai follow</> : <><Share2 size={14} aria-hidden /> membagikan live</>}</p></div>
                <time>{time(e.at)}</time>
              </div>
            ),
          )}
        </Column>

        <Column title={<><Gift size={18} aria-hidden /> Gift</>} count={snap?.gifts ?? 0} empty={!lists.gift.length && "Belum ada gift."}>
          {lists.gift.map((e) => (
            // remounting on every new count replays the flash, so a running combo is visible;
            // the catch-up batch after opening the page does not flash
            <div key={e.fresh ? `${e.key}:${e.count}` : e.key} className={"lv-row lv-gift" + (e.fresh ? " fresh" : "") + (e.done === false ? " combo" : "") + (e.diamonds >= 100 ? " big" : "")}>
              <Avatar src={e.avatar} name={e.name} />
              <div className="lv-body">
                <Who e={e} />
                <p className="lv-text">
                  {e.image && <img className="lv-gift-img" src={e.image} alt="" loading="lazy" referrerPolicy="no-referrer" />}
                  {e.gift || `Gift #${e.giftId}`} <b className="lv-x">x{fmt(e.count)}</b>
                  {e.done === false && <span className="lv-combo">combo…</span>}
                </p>
              </div>
              <div className="lv-side">
                {e.diamonds > 0 && <span className="lv-dia"><Gem size={13} aria-hidden /> {fmt(e.diamonds * e.count)}</span>}
                <time>{time(e.at)}</time>
              </div>
            </div>
          ))}
        </Column>

        <Column title={<><Heart size={18} aria-hidden /> Tap-tap layar</>} count={snap?.likes ?? 0} empty={!lists.like.length && "Belum ada yang tap-tap."}>
          {top.length > 0 && (
            <div className="lv-top">
              <b>Paling rajin tap</b>
              <ol>
                {top.map((t) => (
                  <li key={t.uid}><Avatar src={t.avatar} name={t.name} /><span>{t.name || t.handle}</span><b>{fmt(t.count)}</b></li>
                ))}
              </ol>
            </div>
          )}
          {lists.like.map((e) => (
            <div key={e.id} className="lv-row lv-like">
              <Avatar src={e.avatar} name={e.name} />
              <div className="lv-body"><Who e={e} /><p className="lv-text">tap {fmt(e.count)}×</p></div>
              <time>{time(e.at)}</time>
            </div>
          ))}
        </Column>
      </div>
    </>
  );
}
