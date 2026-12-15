import { useState } from "react";
import { NavLink, Outlet, useLocation, useMatch, useNavigate } from "react-router-dom";
import { AudioLines, ChevronDown, LayoutDashboard, Gamepad2, Gift, HandCoins, Monitor, Music2, Palette, Radio, ScrollText, Settings, ShieldCheck } from "lucide-react";
import { useAuth } from "../auth.jsx";
import MiniPlayer from "../components/MiniPlayer.jsx";
import { Button } from "../components/Button.jsx";
import { Toaster } from "../components/Toast.jsx";

export default function Layout() {
  const { me, logout } = useAuth();
  const navigate = useNavigate();
  // the overlay editor is a workspace: it gets the whole width, without the menu (its own
  // "← Overlay" link leads back)
  const workspace = Boolean(useMatch("/streamers/overlays/:id"));

  const onLogout = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  return (
    <div className={"shell" + (workspace ? " workspace" : "")}>
      {!workspace && <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden><LayoutDashboard size={20} strokeWidth={2.2} /></span>
          <span>Streamer Panel<small>Panel gift</small></span>
        </div>
        <nav className="nav">
          <span className="nav-label">Menu</span>
          <SettingsGroup />
          <NavLink to="/streamers/live"><Radio size={18} aria-hidden />Live</NavLink>
          <NavLink to="/streamers/settings/interactions"><Gift size={18} aria-hidden />Interaksi gift</NavLink>
          <NavLink to="/streamers/overlays"><Monitor size={18} aria-hidden />Overlay</NavLink>
          <NavLink to="/streamers/tts"><AudioLines size={18} aria-hidden />Suara (TTS)</NavLink>
          <NavLink to="/streamers/music"><Music2 size={18} aria-hidden />Musik</NavLink>
          {me?.role === "admin" && <NavLink to="/admin" end><ShieldCheck size={18} aria-hidden />Admin</NavLink>}
          {me?.role === "admin" && <NavLink to="/admin/live-logs"><ScrollText size={18} aria-hidden />Log live</NavLink>}
        </nav>
        <div className="who">
          <span className="who-ava" aria-hidden>{(me?.username || "?").slice(0, 1).toUpperCase()}</span>
          <span className="mono">{me?.username}</span>
          <Button variant="secondary" size="sm" onClick={onLogout}>Keluar</Button>
        </div>
      </aside>}
      <main>
        <Outlet />
      </main>
      <MiniPlayer />
      <Toaster />
    </div>
  );
}

// Pengaturan opens into its pages. It stays open while one of them is shown; otherwise the
// streamer's last choice (open or closed) is remembered.
const SETTINGS_PAGES = [
  { to: "/streamers/settings/account", label: "Akun game", icon: Gamepad2 },
  { to: "/streamers/settings/donations", label: "Sambungkan donasi", icon: HandCoins },
  { to: "/streamers/settings/appearance", label: "Tampilan", icon: Palette },
];

function SettingsGroup() {
  const { pathname } = useLocation();
  const here = SETTINGS_PAGES.some((p) => pathname.startsWith(p.to));
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem("bv.nav.settings") !== "0";
    } catch {
      return true;
    }
  });
  const shown = open || here;
  const toggle = () => {
    const next = !shown;
    setOpen(next);
    try {
      localStorage.setItem("bv.nav.settings", next ? "1" : "0");
    } catch {
      /* private mode: just not remembered */
    }
  };
  return (
    <div className={"nav-group" + (shown ? " open" : "") + (here ? " here" : "")}>
      <button type="button" className="nav-parent" aria-expanded={shown} onClick={toggle}>
        <Settings size={18} aria-hidden />Pengaturan<ChevronDown size={16} className="nav-chev" aria-hidden />
      </button>
      <div className="nav-sub">
        <div>
          {SETTINGS_PAGES.map((p) => (
            <NavLink key={p.to} to={p.to} tabIndex={shown ? 0 : -1}><p.icon size={16} aria-hidden />{p.label}</NavLink>
          ))}
        </div>
      </div>
    </div>
  );
}
