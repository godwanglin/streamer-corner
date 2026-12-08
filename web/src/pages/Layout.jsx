import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { useAuth } from "../auth.jsx";

export default function Layout() {
  const { me, logout } = useAuth();
  const navigate = useNavigate();

  const onLogout = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  return (
    <>
      <nav className="topbar">
        <div className="topbar-inner">
          <span className="brand">Blox Vacuum</span>
          <div className="tabs">
            <NavLink to="/streamers/settings" end>Pengaturan</NavLink>
            <NavLink to="/streamers/live">Live</NavLink>
            <NavLink to="/streamers/settings/interactions">Interaksi gift</NavLink>
            <NavLink to="/streamers/overlays">Overlay</NavLink>
            {me?.role === "admin" && <NavLink to="/admin">Admin</NavLink>}
          </div>
          <div className="who">
            <span className="mono">{me?.username}</span>
            <button className="ghost small" onClick={onLogout}>Keluar</button>
          </div>
        </div>
      </nav>
      <main>
        <Outlet />
      </main>
    </>
  );
}
