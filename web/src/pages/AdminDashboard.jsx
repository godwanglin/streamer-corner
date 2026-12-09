import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { Button } from "../components/Button.jsx";

const ROUTE_LABEL = {
  messaging: "MessagingService",
  longpoll: "Long-polling",
  memory: "MemoryStore",
};

function timeAgo(iso) {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return `${Math.floor(seconds)} dtk lalu`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} mnt lalu`;
  return `${Math.floor(seconds / 3600)} jam lalu`;
}

export default function AdminDashboard() {
  const [dash, setDash] = useState(null);
  const [gifts, setGifts] = useState([]);
  const [links, setLinks] = useState([]);
  const [form, setForm] = useState({ userId: "", username: "", tiktok: "" });
  const [test, setTest] = useState({ username: "", sender: "", gift: "Mawar", coins: 1, amount: 1 });
  const [error, setError] = useState("");

  const loading = useRef(false);
  const load = () => {
    if (loading.current) return; // a slow server: don't stack another round on top
    loading.current = true;
    Promise.allSettled([
      api("/api/dashboard").then(setDash).catch((e) => setError(e.message)),
      api("/api/gifts").then(setGifts),
      api("/api/links").then(setLinks),
    ]).finally(() => {
      loading.current = false;
    });
  };

  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const saveLink = (event) => {
    event.preventDefault();
    setError("");
    api("/api/links", { method: "POST", body: JSON.stringify({ ...form, userId: Number(form.userId) }) })
      .then(() => {
        setForm({ userId: "", username: "", tiktok: "" });
        load();
      })
      .catch((e) => setError(e.message));
  };

  const removeLink = (userId) => {
    api(`/api/links/${userId}`, { method: "DELETE" }).then(load).catch((e) => setError(e.message));
  };

  const sendTest = (event) => {
    event.preventDefault();
    setError("");
    api("/api/test-gift", {
      method: "POST",
      body: JSON.stringify({ ...test, coins: Number(test.coins), amount: Number(test.amount) }),
    })
      .then(load)
      .catch((e) => setError(e.message));
  };

  const route = dash?.route ?? "longpoll";

  return (
    <>
      <header>
        <h1>Admin — Panel Gift</h1>
        <p>Gift TikTok yang masuk ke server game, dan akun streamer yang terhubung.</p>
      </header>

      <div className="cards">
        <div className="card">
          <div className="label">Jalur aktif</div>
          <div className="value"><span className={`pill ${route}`}>{ROUTE_LABEL[route]}</span></div>
        </div>
        <div className="card">
          <div className="label">Server game online</div>
          <div className="value">{dash ? dash.servers?.length ?? 0 : "–"}</div>
        </div>
        <div className="card">
          <div className="label">Gift 1 jam terakhir</div>
          <div className="value">{dash ? dash.giftsLastHour : "–"}</div>
        </div>
        <div className="card">
          <div className="label">Universe terhubung</div>
          <div className="value">{dash?.universeId || "belum diatur"}</div>
        </div>
        <div className="card">
          <div className="label">Open Cloud</div>
          <div className="value">{dash?.messagingReady ? "siap" : "belum diatur"}</div>
        </div>
      </div>

      <section>
        <h2>Server game yang sedang terhubung</h2>
        {dash && (dash.servers?.length ?? 0) === 0 && <div className="empty">Belum ada server yang melapor.</div>}
        {dash && (dash.servers?.length ?? 0) > 0 && (
          <table>
            <thead><tr><th>Pemain</th><th>User ID</th><th>Job ID</th><th>Terakhir lapor</th></tr></thead>
            <tbody>
              {dash.servers.map((s) => (
                <tr key={s.UserID}>
                  <td>{s.Username}</td>
                  <td className="mono">{s.UserID}</td>
                  <td className="mono">{s.JobID.slice(0, 8)}…</td>
                  <td>{timeAgo(s.UpdatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Gift masuk</h2>
        {gifts.length === 0 && <div className="empty">Belum ada gift.</div>}
        {gifts.length > 0 && (
          <table>
            <thead><tr><th>Waktu</th><th>Pengirim</th><th>Untuk</th><th>Gift</th><th>Koin</th><th>Jumlah</th><th>Status</th><th>Jalur</th><th>Trx ID</th></tr></thead>
            <tbody>
              {gifts.map((g) => (
                <tr key={g.TrxID}>
                  <td>{timeAgo(g.ReceivedAt)}</td>
                  <td>{g.Sender ? `@${g.Sender}` : "–"}</td>
                  <td>{g.Username || "–"}</td>
                  <td>{g.GiftName}</td>
                  <td>{g.Coins}</td>
                  <td>{g.Amount}</td>
                  <td className={`status ${g.Status}`}>{g.Status}</td>
                  <td>{g.Route || "–"}</td>
                  <td className="mono">{g.TrxID.slice(0, 10)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Hubungkan akun TikTok ke akun Roblox</h2>
        <form className="row" onSubmit={saveLink}>
          <input required placeholder="User ID Roblox" inputMode="numeric" value={form.userId}
            onChange={(e) => setForm({ ...form, userId: e.target.value })} />
          <input required placeholder="Username Roblox" value={form.username}
            onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <input required placeholder="Username TikTok" value={form.tiktok}
            onChange={(e) => setForm({ ...form, tiktok: e.target.value })} />
          <Button type="submit">Simpan</Button>
        </form>
        {error && <div className="note">{error}</div>}
        <p className="hint">Username TikTok ini yang dicocokkan dengan pemberi gift.</p>
        {links.length > 0 && (
          <table>
            <thead><tr><th>Username Roblox</th><th>User ID</th><th>Username TikTok</th><th></th></tr></thead>
            <tbody>
              {links.map((l) => (
                <tr key={l.UserID}>
                  <td>{l.Username}</td>
                  <td className="mono">{l.UserID}</td>
                  <td>@{l.TikTokUsername}</td>
                  <td><Button variant="danger" size="sm" onClick={() => removeLink(l.UserID)}>Hapus</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Kirim gift percobaan</h2>
        <form className="row" onSubmit={sendTest}>
          <input required placeholder="Username Roblox tujuan" value={test.username}
            onChange={(e) => setTest({ ...test, username: e.target.value })} />
          <input placeholder="Pengirim (nama TikTok)" value={test.sender}
            onChange={(e) => setTest({ ...test, sender: e.target.value })} />
          <input required placeholder="Nama gift" value={test.gift}
            onChange={(e) => setTest({ ...test, gift: e.target.value })} />
          <input required type="number" min="0" placeholder="Koin" value={test.coins}
            onChange={(e) => setTest({ ...test, coins: e.target.value })} />
          <input required type="number" min="1" placeholder="Jumlah" value={test.amount}
            onChange={(e) => setTest({ ...test, amount: e.target.value })} />
          <Button variant="secondary" type="submit">Kirim</Button>
        </form>
        <p className="hint">Masuk ke antrean yang sama dengan gift sungguhan, jadi bisa dipakai untuk mengetes sambungan ke game.</p>
      </section>
    </>
  );
}
