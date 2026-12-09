import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { Check, Gamepad2, HandCoins, HeartHandshake, Palette, X } from "lucide-react";
import { THEMES, useTheme } from "../theme.js";
import { copyText } from "./Overlays.jsx";
import { Link } from "react-router-dom";
import { api } from "../api.js";
import { RobloxBadge, TikTokLiveBadge, useStreamerStatus } from "../useStatus.jsx";
import { Button } from "../components/Button.jsx";
import { toast } from "../components/Toast.jsx";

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

function CopyRow({ label, value, secret }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!(await copyText(value))) return;
    toast(`${label} disalin.`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };
  // A secret URL (the Sociabuzz webhook carries a token) stays hidden until asked, like the key.
  const display = secret && !shown ? value.replace(/[^/]+$/, (t) => masked(t)) : value;
  return (
    <div className="kv">
      <span className="kv-label">{label}</span>
      <code className="kv-value">{display}</code>
      <div className="kv-actions">
        {secret && (
          <Button variant="secondary" size="sm" onClick={() => setShown((s) => !s)}>{shown ? "Sembunyikan" : "Lihat"}</Button>
        )}
        <Button size="sm" onClick={copy}>{copied ? <><Check size={14} aria-hidden /> Tersalin</> : "Salin"}</Button>
      </div>
    </div>
  );
}

function StatusChip({ on, children }) {
  return <span className={`chip ${on ? "chip-on" : "chip-off"}`}><i />{children}</span>;
}

function Parsed({ result, show }) {
  if (result.error) return <p className="parsed note">{result.error}</p>;
  if (!result.value) return null;
  return <p className="parsed ok-text">Terbaca: <span className="mono">{show(result.value)}</span></p>;
}

// Each card saves on its own, so a blank box in one card can never touch the other cards.
function useCardSave() {
  const [state, setState] = useState({ busy: false, text: "", ok: true });
  const run = async (fn, okText = "Tersimpan") => {
    setState({ busy: true, text: "", ok: true });
    try {
      await fn();
      setState({ busy: false, text: okText, ok: true });
      setTimeout(() => setState((s) => (s.text === okText ? { ...s, text: "" } : s)), 2600);
    } catch (e) {
      setState({ busy: false, text: e.message, ok: false });
    }
  };
  return [state, run];
}

function SaveButton({ state, disabled, children = "Simpan" }) {
  return (
    <div className="card-save">
      {state.text && <span className={`save-msg ${state.ok ? "ok-text" : "note"}`}>{state.text}</span>}
      <Button variant="success" type="submit" disabled={disabled || state.busy}>{state.busy ? "Menyimpan…" : children}</Button>
    </div>
  );
}

function SociabuzzGuide({ onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className="modal-back" onClick={onClose}>
      <div className="guide-modal" role="dialog" aria-modal="true" aria-labelledby="guide-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="guide-title">Cara ambil URL overlay Sociabuzz</h2>
          <button type="button" className="icon-plain" aria-label="Tutup" onClick={onClose}><X size={18} /></button>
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
    </div>,
    document.body,
  );
}

function AccountCard({ saved, onSaved, presence }) {
  const linked = saved.robloxUserId > 0;
  const [edit, setEdit] = useState(!linked);
  const [form, setForm] = useState({ robloxUsername: saved.robloxUsername, tiktokUsername: saved.tiktokUsername });
  const [state, run] = useCardSave();

  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const s = await api("/api/streamer/settings", {
        method: "PUT",
        body: { robloxUsername: form.robloxUsername, tiktokUsername: form.tiktokUsername },
      });
      onSaved(s);
      setEdit(false);
    });
  };
  const cancel = () => {
    setForm({ robloxUsername: saved.robloxUsername, tiktokUsername: saved.tiktokUsername });
    setEdit(false);
  };

  return (
    <form className="card-panel" onSubmit={submit} style={{ "--i": 0 }}>
      <div className="card-head">
        <span className="card-icon" aria-hidden><Gamepad2 size={22} /></span>
        <div className="card-title">
          <h2>Akun game</h2>
          <p>Gift dari live TikTok ini dikirim ke server Roblox tempat akunmu sedang main.</p>
        </div>
        {linked && <StatusChip on>terhubung</StatusChip>}
      </div>

      {linked && !edit && (
        <div className="kv-list">
          <div className="kv"><span className="kv-label">Akun Roblox</span><b className="kv-value plain">{saved.robloxUsername}</b><span className="mono dim">ID {saved.robloxUserId}</span></div>
          <div className="kv"><span className="kv-label">Akun TikTok</span><b className="kv-value plain">@{saved.tiktokUsername}</b><TikTokLiveBadge status={presence} /></div>
          <div className="kv"><span className="kv-label">Di game</span><span className="kv-value plain"><RobloxBadge status={presence} /></span></div>
        </div>
      )}

      {edit && (
        <div className="field-grid">
          <label>
            Username Roblox
            <input required placeholder="contoh: aiden_22095" value={form.robloxUsername}
              onChange={(e) => setForm((f) => ({ ...f, robloxUsername: e.target.value }))} />
          </label>
          <label>
            Username TikTok
            <div className="prefixed">
              <span>@</span>
              <input required placeholder="akun tempat kamu live" value={form.tiktokUsername}
                onChange={(e) => setForm((f) => ({ ...f, tiktokUsername: e.target.value.replace(/^@/, "") }))} />
            </div>
          </label>
        </div>
      )}

      <div className="card-foot">
        <p className="foot">Atur efek tiap gift di <Link to="/streamers/settings/interactions">Interaksi gift</Link>.</p>
        {edit ? (
          <div className="row">
            {linked && <Button variant="secondary" onClick={cancel}>Batal</Button>}
            <SaveButton state={state} disabled={!form.robloxUsername.trim() || !form.tiktokUsername.trim()} />
          </div>
        ) : (
          <div className="row">
            {state.text && <span className={`save-msg ${state.ok ? "ok-text" : "note"}`}>{state.text}</span>}
            <Button variant="secondary" onClick={() => setEdit(true)}>Edit akun</Button>
          </div>
        )}
      </div>
    </form>
  );
}

function SaweriaCard({ saved, onSaved }) {
  const [url, setUrl] = useState("");
  const [state, run] = useCardSave();
  const parsed = saweriaKeyFrom(url);
  const origin = window.location.origin;

  const submit = (e) => {
    e.preventDefault();
    if (!parsed.value || parsed.error) return;
    run(async () => {
      onSaved(await api("/api/streamer/settings/donations", { method: "PUT", body: { saweriaKey: parsed.value } }));
      setUrl("");
    });
  };

  return (
    <form className="card-panel" onSubmit={submit} style={{ "--i": 0 }}>
      <div className="card-head">
        <span className="card-icon" aria-hidden><HandCoins size={22} /></span>
        <div className="card-title">
          <h2>Saweria</h2>
          <p>Donasi Saweria tampil di overlay, lengkap dengan video YouTube atau TikTok yang dikirim donatur.</p>
        </div>
        <StatusChip on={saved.saweria}>{saved.saweria ? "tersambung" : "belum tersambung"}</StatusChip>
      </div>

      <div className="kv-list">
        <div className="kv">
          <span className="kv-label">Stream key</span>
          {saved.saweria
            ? <code className="kv-value">{saved.saweriaMasked}</code>
            : <span className="kv-value plain dim">belum diisi</span>}
        </div>
        <CopyRow label="URL webhook" value={`${origin}/api/webhook/saweria`} />
      </div>

      <label>
        {saved.saweria ? "Ganti dengan URL overlay baru" : "URL overlay Saweria"}
        <input autoComplete="off" spellCheck={false} value={url}
          placeholder="https://saweria.co/widgets/…?streamKey=…"
          onChange={(e) => setUrl(e.target.value)} />
        <Parsed result={parsed} show={masked} />
      </label>

      <ol className="steps">
        <li>Buka <a href="https://saweria.co/overlays?i=alert" target="_blank" rel="noreferrer">saweria.co/overlays</a>, salin URL overlay mana saja (alert, mediashare, dan lainnya), lalu tempel di atas. Stream key-nya diambil otomatis.</li>
        <li>Buka <a href="https://saweria.co/admin/integrations" target="_blank" rel="noreferrer">saweria.co/admin/integrations</a>, kartu <b>Webhook</b>, lalu tempel URL webhook di atas.</li>
      </ol>

      <div className="card-foot">
        <span className="foot">{saved.saweria ? "Kolom kosong = stream key lama tetap dipakai." : ""}</span>
        <SaveButton state={state} disabled={!parsed.value || Boolean(parsed.error)} />
      </div>
    </form>
  );
}

function SociabuzzCard({ saved, onSaved }) {
  const [url, setUrl] = useState("");
  const [guide, setGuide] = useState(false);
  const [state, run] = useCardSave();
  const parsed = sociabuzzIdFrom(url);
  const origin = window.location.origin;
  const on = Boolean(saved.sociabuzzChannel);

  const submit = (e) => {
    e.preventDefault();
    if (!parsed.value || parsed.error) return;
    run(async () => {
      onSaved(await api("/api/streamer/settings/donations", { method: "PUT", body: { sociabuzzChannel: url.trim() } }));
      setUrl("");
    });
  };

  return (
    <form className="card-panel" onSubmit={submit} style={{ "--i": 1 }}>
      <div className="card-head">
        <span className="card-icon" aria-hidden><HeartHandshake size={22} /></span>
        <div className="card-title">
          <h2>Sociabuzz</h2>
          <p>Donasi Sociabuzz tampil di overlay, dan video TikTok atau Instagram-nya ikut bersuara.</p>
        </div>
        <StatusChip on={on}>{on ? "tersambung" : "belum tersambung"}</StatusChip>
      </div>

      <div className="kv-list">
        <div className="kv">
          <span className="kv-label">ID kanal</span>
          {on ? <code className="kv-value">{saved.sociabuzzChannel}</code> : <span className="kv-value plain dim">belum diisi</span>}
        </div>
        {saved.sociabuzzToken && (
          <CopyRow label="URL webhook" value={`${origin}/api/webhook/sociabuzz/${saved.sociabuzzToken}`} secret />
        )}
      </div>

      <label>
        {on ? "Ganti dengan URL overlay baru" : "URL overlay Sociabuzz"}
        <input autoComplete="off" spellCheck={false} value={url}
          placeholder="https://sociabuzz.com/pro/tribe/…/5223662971?…"
          onChange={(e) => setUrl(e.target.value)} />
        <Parsed result={parsed} show={(id) => `ID kanal ${id}`} />
      </label>

      <ol className="steps">
        <li><Button variant="link" onClick={() => setGuide(true)}>Lihat cara ambil URL overlay</Button>. Tempel hasilnya di kolom di atas, ID kanalnya diambil otomatis.</li>
        <li>Buka menu <b>Integration</b> di dashboard Sociabuzz, lalu tempel URL webhook di atas.</li>
      </ol>
      {guide && <SociabuzzGuide onClose={() => setGuide(false)} />}

      <div className="card-foot">
        <span className="foot">{on ? "Kolom kosong = ID kanal lama tetap dipakai." : ""}</span>
        <SaveButton state={state} disabled={!parsed.value || Boolean(parsed.error)} />
      </div>
    </form>
  );
}

// Pengaturan is three pages in the sidebar: Akun game, Sambungkan donasi, Tampilan.
function useSettings() {
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api("/api/streamer/settings").then(setSaved).catch((e) => setError(e.message));
  }, []);
  return { saved, setSaved, error };
}

function Page({ title, desc, error, loading, children }) {
  return (
    <div className="page">
      <header className="page-head">
        <h1>{title}</h1>
        <p>{desc}</p>
      </header>
      {error && <p className="banner note">{error}</p>}
      {loading && !error && <div className="card-panel skeleton" />}
      {!loading && <div className="card-stack">{children}</div>}
    </div>
  );
}

export function AccountSettings() {
  const { saved, setSaved, error } = useSettings();
  const presence = useStreamerStatus();
  const linked = saved && saved.robloxUserId > 0;
  return (
    <Page title="Akun game" error={error} loading={!saved}
      desc="Hubungkan akun Roblox dan akun TikTok kamu, supaya gift dari live TikTok masuk ke game.">
      {saved && <AccountCard saved={saved} onSaved={setSaved} presence={presence} />}
      {linked && (
        <p className="hint center">Sudah terhubung. Lanjut <Link to="/streamers/settings/donations">sambungkan Saweria atau Sociabuzz</Link>, atau atur efek tiap gift di <Link to="/streamers/settings/interactions">Interaksi gift</Link>.</p>
      )}
    </Page>
  );
}

export function DonationSettings() {
  const { saved, setSaved, error } = useSettings();
  const linked = saved && saved.robloxUserId > 0;
  return (
    <Page title="Sambungkan donasi" error={error} loading={!saved}
      desc="Sambungkan Saweria dan Sociabuzz supaya donasinya tampil di overlay dan bisa dibacakan.">
      {saved && (linked ? (
        <>
          <SaweriaCard saved={saved} onSaved={setSaved} />
          <SociabuzzCard saved={saved} onSaved={setSaved} />
        </>
      ) : (
        <p className="hint center">Hubungkan <Link to="/streamers/settings/account">akun game</Link> dulu, setelah itu Saweria dan Sociabuzz bisa disambungkan.</p>
      ))}
    </Page>
  );
}

export function AppearanceSettings() {
  return (
    <Page title="Tampilan" desc="Atur gaya panel ini.">
      <ThemeCard />
    </Page>
  );
}

// The panel's look. Only this browser remembers it; overlays in OBS / TikTok LIVE Studio are not
// affected.
function ThemeCard() {
  const [theme, setTheme] = useTheme();
  return (
    <section className="card-panel" style={{ "--i": 0 }}>
      <div className="card-head">
        <span className="card-icon" aria-hidden><Palette size={22} /></span>
        <div className="card-title">
          <h2>Tampilan panel</h2>
          <p>Pilih gaya panel ini. Hanya untuk browser ini, overlay di OBS / TikTok LIVE Studio tidak ikut berubah.</p>
        </div>
      </div>
      <div className="theme-picks" role="radiogroup" aria-label="Tema panel">
        {THEMES.map((t) => (
          <button key={t.id} type="button" role="radio" aria-checked={theme === t.id} className={"theme-pick" + (theme === t.id ? " on" : "")} onClick={() => setTheme(t.id)}>
            <span className={"theme-swatch " + t.id} aria-hidden><i /><i /><i /></span>
            <span className="theme-text"><b>{t.label}</b><em>{t.hint}</em></span>
            {theme === t.id && <Check size={18} className="theme-check" aria-hidden />}
          </button>
        ))}
      </div>
    </section>
  );
}
