import { NavLink, Outlet, useMatch, useNavigate } from "react-router-dom";
import { BrushCleaning, Gift, Monitor, Radio, ScrollText, Settings, ShieldCheck } from "lucide-react";
import { useAuth } from "../auth.jsx";
import MiniPlayer from "../components/MiniPlayer.jsx";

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
          <span className="brand-mark" aria-hidden><BrushCleaning size={20} strokeWidth={2.2} /></span>
          <span>Blox Vacuum<small>Streamer panel</small></span>
        </div>
        <nav className="nav">
          <span className="nav-label">Menu</span>
          <NavLink to="/streamers/settings" end><Settings size={18} aria-hidden />Pengaturan</NavLink>
          <NavLink to="/streamers/live"><Radio size={18} aria-hidden />Live</NavLink>
          <NavLink to="/streamers/settings/interactions"><Gift size={18} aria-hidden />Interaksi gift</NavLink>
          <NavLink to="/streamers/overlays"><Monitor size={18} aria-hidden />Overlay</NavLink>
          {me?.role === "admin" && <NavLink to="/admin" end><ShieldCheck size={18} aria-hidden />Admin</NavLink>}
          {me?.role === "admin" && <NavLink to="/admin/live-logs"><ScrollText size={18} aria-hidden />Log live</NavLink>}
        </nav>
        <div className="who">
          <span className="who-ava" aria-hidden>{(me?.username || "?").slice(0, 1).toUpperCase()}</span>
          <span className="mono">{me?.username}</span>
          <button className="ghost small" onClick={onLogout}>Keluar</button>
        </div>
      </aside>}
      <main>
        <Outlet />
      </main>
      <MiniPlayer />
    </div>
  );
}
