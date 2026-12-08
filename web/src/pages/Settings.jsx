import { useEffect, useState } from "react";
import { copyText } from "./Overlays.jsx";
import { Link } from "react-router-dom";
import { api } from "../api.js";
import { RobloxBadge, TikTokLiveBadge, useStreamerStatus } from "../useStatus.jsx";

// The overlay URL is what streamers already have open in OBS, so it is what they paste. The
// server does the same parsing again; this copy only shows what will be saved before saving.
const asUrl = (raw) => {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
};

function saweriaKeyFrom(raw) {
  if (!raw.trim()) return { value: "" };
  const u = asUrl(raw);
  if (!u) return { value: raw.trim() };
  const key = u.searchParams.get("streamKey") || "";
  return key ? { value: key } : { error: "URL ini tidak berisi ?streamKey=" };
}

function sociabuzzIdFrom(raw) {
  if (!raw.trim()) return { value: "" };
  const u = asUrl(raw);
  if (!u) return /^\d{1,20}$/.test(raw.trim()) ? { value: raw.trim() } : { error: "ID kanal hanya berisi angka" };
  if (u.hostname.endsWith("sociabuzz.com") && u.pathname.split("/").filter(Boolean)[0] === "proaccount") {
    return { error: "Ini alamat halaman dashboard, bukan widget overlay. Salin URL yang diawali sociabuzz.com/pro/tribe/" };
  }
  const id = u.pathname.split("/").filter(Boolean).reverse().find((p) => /^\d{1,20}$/.test(p));
  return id ? { value: id } : { error: "URL ini tidak berisi ID kanal" };
}

// Only the first and last few characters, so the key never sits whole on screen during a stream.
const masked = (key) => (key.length <= 8 ? "••••" : `${key.slice(0, 4)}••••${key.slice(-4)}`);

function CopyRow({ label, value }) {
  return (
    <li>
      <span>{label}</span>
      <b className="mono copy-value">{value}</b>
      <button type="button" className="small" onClick={() => copyText(value)}>Salin</button>
    </li>
  );
}

function Parsed({ result, show }) {
  if (result.error) return <p className="parsed note">{result.error}</p>;
  if (!result.value) return null;
  return <p className="parsed ok-text">Terbaca: <span className="mono">{show(result.value)}</span></p>;
}

function SociabuzzGuide({ onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="guide-modal" role="dialog" aria-modal="true" aria-labelledby="guide-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="guide-title">Cara ambil URL overlay Sociabuzz</h2>
          <button type="button" className="icon-plain" aria-label="Tutup" onClick={onClose}>✕</button>
        </div>
        <ol className="guide-steps">
          <li>Masuk ke akun Sociabuzz kamu, lalu buka halaman profilmu. Menu overlay tidak ada di halaman utama, jadi pastikan kamu sudah login.</li>
          <li>
            Di menu samping, klik <b>Overlay Live Streaming</b>.
            <img src="/guide/sociabuzz-overlay-menu.png" alt="Menu samping profil Sociabuzz, Overlay Live Streaming ada di bawah Menu Creator" />
          </li>
          <li>
            Scroll sedikit ke bawah sampai bagian widget (Alert, Media Share, dan lainnya). Di kotak <b>URL Widget</b>, klik tombol <b>Salin</b>, lalu tempel di kolom URL overlay.
            <img src="/guide/sociabuzz-overlay-copy.png" alt="Kotak URL Widget Sociabuzz dengan tombol Salin di sebelah kanannya" />
          </li>
        </ol>
        <p className="guide-note">Yang disalin harus diawali <b>sociabuzz.com/pro/tribe/</b>. Jangan salin alamat halaman dashboard (<b>sociabuzz.com/proaccount/…</b>), karena angka di situ adalah ID akun, bukan ID kanal.</p>
      </div>
    </div>
  );
}

export default function Settings() {
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState({ robloxUsername: "", tiktokUsername: "", saweriaUrl: "", sociabuzzUrl: "" });
  const [status, setStatus] = useState({ text: "", ok: true });
  const [busy, setBusy] = useState(false);
  const [guide, setGuide] = useState(false);
  const [editAccount, setEditAccount] = useState(false);
  const presence = useStreamerStatus();

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const load = (s) => {
    setSaved(s);
    setEditAccount(false);
    set({ robloxUsername: s.robloxUsername, tiktokUsername: s.tiktokUsername, saweriaUrl: "", sociabuzzUrl: "" });
  };
  // Cancelling puts the saved names back, so a half-typed edit is not sent by the next Simpan.
  const cancelAccountEdit = () => {
    setEditAccount(false);
    set({ robloxUsername: saved.robloxUsername, tiktokUsername: saved.tiktokUsername });
  };

  useEffect(() => {
    api("/api/streamer/settings")
      .then(load)
      .catch((e) => setStatus({ text: e.message, ok: false }));
  }, []);

  const saweria = saweriaKeyFrom(form.saweriaUrl);
  const sociabuzz = sociabuzzIdFrom(form.sociabuzzUrl);
  const invalid = Boolean(saweria.error || sociabuzz.error);

  const submit = async (event) => {
    event.preventDefault();
    if (invalid) return;
    setBusy(true);
    setStatus({ text: "", ok: true });
    try {
      const s = await api("/api/streamer/settings", {
        method: "PUT",
        body: {
          robloxUsername: form.robloxUsername,
          tiktokUsername: form.tiktokUsername,
          saweriaKey: saweria.value,
          sociabuzzChannel: sociabuzz.value,
        },
      });
      load(s);
      setStatus({ text: "Tersimpan.", ok: true });
    } catch (e) {
      setStatus({ text: e.message, ok: false });
    } finally {
      setBusy(false);
    }
  };

  const linked = saved && saved.robloxUserId > 0;
  const origin = window.location.origin;

  return (
    <>
      <header>
        <h1>Pengaturan streamer</h1>
        <p>Hubungkan akun game, lalu sambungkan Saweria dan Sociabuzz supaya donasinya tampil di overlay.</p>
      </header>

      <form onSubmit={submit} className="settings">
        <section className="panel">
          <h2>Akun game</h2>
          <p className="lead">Gift yang masuk ke live TikTok ini dikirim ke server Roblox tempat akunmu sedang main.</p>
          {(!linked || editAccount) && (
            <div className="stack">
              <label>
                Username Roblox
                <input required placeholder="contoh: aiden_22095" value={form.robloxUsername}
                  onChange={(e) => set({ robloxUsername: e.target.value })} />
              </label>
              <label>
                Username TikTok
                <div className="prefixed">
                  <span>@</span>
                  <input required placeholder="akun tempat kamu live" value={form.tiktokUsername}
                    onChange={(e) => set({ tiktokUsername: e.target.value.replace(/^@/, "") })} />
                </div>
              </label>
              {linked && (
                <div className="row">
                  <button type="button" className="small" onClick={cancelAccountEdit}>Batal</button>
                </div>
              )}
            </div>
          )}
          {linked && (
            <ul className="facts">
              <li><span>Akun Roblox</span><b>{saved.robloxUsername}</b><span className="mono dim">ID {saved.robloxUserId}</span></li>
              <li><span>Akun TikTok</span><b>@{saved.tiktokUsername}</b><TikTokLiveBadge status={presence} /></li>
              <li><span>Di game</span><RobloxBadge status={presence} /></li>
            </ul>
          )}
          {linked && !editAccount && (
            <div className="row">
              <button type="button" className="small" onClick={() => setEditAccount(true)}>Edit akun</button>
            </div>
          )}
          <p className="foot">Atur efek tiap gift di <Link to="/streamers/settings/interactions">Interaksi gift</Link>.</p>
        </section>

        <section className="panel">
          <h2>Saweria</h2>
          <p className="lead">Donasi Saweria tampil di overlay, lengkap dengan video YouTube atau TikTok yang dikirim donatur.</p>
          <div className="stack">
            <label>
              URL overlay Saweria
              <input autoComplete="off" spellCheck={false} value={form.saweriaUrl}
                placeholder={saved?.saweria ? "sudah tersambung, tempel lagi untuk mengganti" : "https://saweria.co/widgets/…?streamKey=…"}
                onChange={(e) => set({ saweriaUrl: e.target.value })} />
              <Parsed result={saweria} show={masked} />
            </label>
          </div>
          <ol className="steps">
            <li>Buka <a href="https://saweria.co/overlays?i=alert" target="_blank" rel="noreferrer">saweria.co/overlays</a>, salin URL overlay mana saja (alert, mediashare, dan lainnya), lalu tempel di atas. Stream key-nya diambil otomatis.</li>
            <li>Buka <a href="https://saweria.co/admin/integrations" target="_blank" rel="noreferrer">saweria.co/admin/integrations</a>, kartu <b>Webhook</b>, lalu tempel URL webhook di bawah ini.</li>
          </ol>
          {linked && (
            <ul className="facts">
              <CopyRow label="URL webhook" value={`${origin}/api/webhook/saweria`} />
              <li>
                <span>Status</span>
                <b className={saved.saweria ? "ok-text" : "note"}>{saved.saweria ? "tersambung" : "belum tersambung"}</b>
              </li>
            </ul>
          )}
        </section>

        <section className="panel">
          <h2>Sociabuzz</h2>
          <p className="lead">Donasi Sociabuzz tampil di overlay, dan video TikTok atau Instagram-nya ikut bersuara.</p>
          <div className="stack">
            <label>
              URL overlay Sociabuzz
              <input autoComplete="off" spellCheck={false} value={form.sociabuzzUrl}
                placeholder={saved?.sociabuzzChannel ? `sudah tersambung (ID ${saved.sociabuzzChannel}), tempel lagi untuk mengganti` : "https://sociabuzz.com/pro/tribe/…/5223662971?…"}
                onChange={(e) => set({ sociabuzzUrl: e.target.value })} />
              <Parsed result={sociabuzz} show={(id) => `ID kanal ${id}`} />
            </label>
          </div>
          <ol className="steps">
            <li><button type="button" className="linkish" onClick={() => setGuide(true)}>Lihat cara ambil URL overlay</button>. Tempel hasilnya di kolom di atas, ID kanalnya diambil otomatis.</li>
            <li>
              Buka menu <b>Integration</b> di dashboard Sociabuzz, lalu tempel URL webhook di bawah ini.
              <img className="guide" src="/guide/sociabuzz-webhook.png" alt="Letak menu Integration di dashboard Sociabuzz"
                onError={(e) => { e.currentTarget.hidden = true; }} />
            </li>
          </ol>
          {guide && <SociabuzzGuide onClose={() => setGuide(false)} />}
          {linked && saved.sociabuzzToken && (
            <ul className="facts">
              <CopyRow label="URL webhook" value={`${origin}/api/webhook/sociabuzz/${saved.sociabuzzToken}`} />
              <li>
                <span>Status</span>
                <b className={saved.sociabuzzChannel ? "ok-text" : "note"}>
                  {saved.sociabuzzChannel ? `tersambung, ID kanal ${saved.sociabuzzChannel}` : "tempel URL overlay dulu"}
                </b>
              </li>
            </ul>
          )}
        </section>

        <div className="row save-row">
          <button type="submit" disabled={busy || invalid}>{busy ? "Menyimpan…" : "Simpan"}</button>
          {status.text && <span className={status.ok ? "ok-text" : "note"}>{status.text}</span>}
        </div>
      </form>
    </>
  );
}
