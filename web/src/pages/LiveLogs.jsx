import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { Button } from "../components/Button.jsx";

// Admin: every account's TikTok LIVE reader right now, and its history (live found, lost,
// blocked, which room). Names here are panel usernames; TikTok names never reach this page.

const STATE = {
  live: ["Membaca live", "ok"],
  connecting: ["Menyambung", "wait"],
  offline: ["Tidak live", "idle"],
  stopped: ["Berhenti", "idle"],
  error: ["Error", "bad"],
  blocked: ["Diblokir TikTok", "bad"],
  limited: ["Kuota habis", "bad"],
  info: ["Info", "info"],
};

function ago(ms, now) {
  if (!ms) return "–";
  const s = Math.max(0, Math.floor(((now || Date.now()) - ms) / 1000));
  if (s < 60) return `${s} dtk lalu`;
  if (s < 3600) return `${Math.floor(s / 60)} mnt lalu`;
  if (s < 86400) return `${Math.floor(s / 3600)} jam lalu`;
  return `${Math.floor(s / 86400)} hari lalu`;
}

const clock = (ms) =>
  new Date(ms).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

function State({ s }) {
  const [label, tone] = STATE[s] || [s, "idle"];
  return <span className={`ll-state ${tone}`}><i />{label}</span>;
}

export default function LiveLogs() {
  const [data, setData] = useState(null);
  const [older, setOlder] = useState([]);
  const [account, setAccount] = useState("");
  const [error, setError] = useState("");
  const [more, setMore] = useState(true);
  const busy = useRef(false);

  const load = () => {
    if (busy.current) return;
    busy.current = true;
    api(`/api/admin/live-logs${account ? `?account=${account}` : ""}`)
      .then((d) => { setData(d); setError(""); })
      .catch((e) => setError(e.message))
      .finally(() => { busy.current = false; });
  };

  useEffect(() => {
    setOlder([]);
    setMore(true);
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [account]); // eslint-disable-line react-hooks/exhaustive-deps

  const logs = [...(data?.logs || []), ...older.filter((o) => !(data?.logs || []).some((l) => l.id === o.id))];

  const loadOlder = () => {
    const last = logs[logs.length - 1];
    if (!last) return;
    const q = new URLSearchParams({ before: last.id, ...(account ? { account } : {}) });
    api(`/api/admin/live-logs?${q}`)
      .then((d) => {
        setOlder((o) => [...o, ...d.logs]);
        if (d.logs.length < 200) setMore(false);
      })
      .catch((e) => setError(e.message));
  };

  const now = data?.now;
  const names = {};
  for (const r of data?.readers || []) names[r.account] = r.name;
  for (const l of logs) if (l.name) names[l.account] = l.name;

  return (
    <>
      <header>
        <h1>Log live TikTok</h1>
        <p>Pembaca live tiap akun: sedang membaca room mana, kapan terakhir ada event, dan riwayat perubahannya. Room ditulis 6 digit terakhir.</p>
      </header>

      <div className="cards">
        <div className="card">
          <div className="label">Pembaca</div>
          <div className="value">{!data ? "–" : !data.available ? "tidak tersedia" : data.running ? "jalan" : "diam"}</div>
        </div>
        <div className="card">
          <div className="label">Akun dibaca</div>
          <div className="value">{data ? data.readers.length : "–"}</div>
        </div>
        <div className="card">
          <div className="label">Jeda TikTok</div>
          <div className="value">{data?.blockedUntil ? `${data.pause === "limited" ? "kuota" : "blokir"} s/d ${new Date(data.blockedUntil).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}` : "tidak ada"}</div>
        </div>
      </div>
      {data && !data.available && <div className="note">{data.why}</div>}
      {error && <div className="note">{error}</div>}

      <section>
        <h2>Sedang dibaca</h2>
        {data && data.readers.length === 0 && <div className="empty">Tidak ada akun yang sedang dibaca. Pembaca jalan selama panel Live, overlay, atau game akun itu terbuka.</div>}
        {data && data.readers.length > 0 && (
          <div className="ll-scroll">
            <table>
              <thead><tr><th>Akun</th><th>Status</th><th>Room</th><th>Live sejak</th><th>Event terakhir</th><th>Penonton</th><th>Gift</th><th>Ke game</th><th>Dibuka</th></tr></thead>
              <tbody>
                {data.readers.map((r) => {
                  const quiet = r.state === "live" && (!r.lastEvent || now - r.lastEvent > 10 * 60000);
                  return (
                    <tr key={r.account}>
                      <td><b>{r.name || "?"}</b> <span className="mono ll-dim">#{r.account}</span></td>
                      <td><State s={r.state} /></td>
                      <td className="mono">{r.room ? `…${r.room}` : "–"}</td>
                      <td>{r.since ? ago(r.since, now) : "–"}</td>
                      <td className={quiet ? "ll-warn" : ""} title={quiet ? "Live tapi tidak ada event lebih dari 10 menit" : ""}>{ago(r.lastEvent, now)}</td>
                      <td>{r.viewers}</td>
                      <td>{r.gifts}</td>
                      <td>{r.sent}</td>
                      <td>{ago(r.watched, now)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <div className="ll-head">
          <h2>Riwayat</h2>
          <select value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Filter akun">
            <option value="">Semua akun</option>
            {Object.entries(names).map(([id, n]) => <option key={id} value={id}>{n || "?"} (#{id})</option>)}
          </select>
        </div>
        {data && logs.length === 0 && <div className="empty">Belum ada riwayat.</div>}
        {logs.length > 0 && (
          <div className="ll-scroll">
            <table>
              <thead><tr><th>Waktu</th><th>Akun</th><th>Status</th><th>Room</th><th>Keterangan</th></tr></thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td className="mono ll-time" title={ago(l.at, now)}>{clock(l.at)}</td>
                    <td>{l.name || "?"} <span className="mono ll-dim">#{l.account}</span></td>
                    <td><State s={l.state} /></td>
                    <td className="mono">{l.room ? `…${l.room}` : "–"}</td>
                    <td>{l.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {logs.length >= 200 && more && <Button variant="secondary" size="sm" className="ll-more" onClick={loadOlder}>Muat lebih lama</Button>}
      </section>
    </>
  );
}
