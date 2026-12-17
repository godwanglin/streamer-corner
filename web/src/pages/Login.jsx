import { useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { api } from "../api.js";
import { homeFor, useAuth } from "../auth.jsx";
import { Button } from "../components/Button.jsx";

export default function Login() {
  const { me, setMe } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [mode, setMode] = useState("login");
  const [form, setForm] = useState({ username: "", password: "", code: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [ticket] = useState(() => new URLSearchParams(location.hash.slice(1)).get("ticket"));
  useEffect(() => {
    if (ticket) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, [ticket]);

  if (ticket) {
    const enter = async () => {
      if (busy || me !== null) return;
      setBusy(true);
      try {
        const account = await api("/api/auth/discord", { method: "POST", body: { ticket } });
        setMe(account);
        navigate(homeFor(account), { replace: true });
      } catch (e) {
        setError(e.message);
        setBusy(false);
      }
    };
    return (
      <div className="auth-page">
        <div className="auth-card">
          <h1>Streamer Panel</h1>
          {me ? <>
            <p className="hint">Kamu sudah masuk sebagai {me.username}. Keluar dulu untuk berganti akun.</p>
            <Button onClick={() => navigate(homeFor(me), { replace: true })}>Buka panel</Button>
          </> : <>
            <p className="hint">Lanjutkan hanya jika kamu sendiri yang meminta tautan ini dari Eclipse Warden lewat Discord.</p>
            {error && <div className="note" role="alert">{error}</div>}
            <Button onClick={enter} disabled={busy || me === undefined}>{busy ? "Memeriksa…" : "Masuk ke Panel"}</Button>
          </>}
        </div>
      </div>
    );
  }

  if (me) return <Navigate to={homeFor(me)} replace />;

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const path = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const body = mode === "login" ? { username: form.username, password: form.password } : form;
      const account = await api(path, { method: "POST", body });
      setMe(account);
      const from = location.state?.from;
      navigate(from && from !== "/login" ? from : homeFor(account), { replace: true });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <h1>Streamer Panel</h1>
        <p className="hint">Panel streamer: hubungkan TikTok ke game dan atur efek tiap gift.</p>
        <div className="segmented">
          <button type="button" className={mode === "login" ? "on" : ""} onClick={() => setMode("login")}>Masuk</button>
          <button type="button" className={mode === "register" ? "on" : ""} onClick={() => setMode("register")}>Daftar</button>
        </div>
        <label>
          Username
          <input required autoComplete="username" value={form.username} onChange={set("username")} />
        </label>
        <label>
          Password
          <input required type="password" minLength={mode === "register" ? 8 : undefined}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            value={form.password} onChange={set("password")} />
        </label>
        {mode === "register" && (
          <label>
            Kode undangan
            <input required autoComplete="off" value={form.code} onChange={set("code")} />
          </label>
        )}
        {error && <div className="note">{error}</div>}
        <Button type="submit" disabled={busy}>{busy ? "Tunggu…" : mode === "login" ? "Masuk" : "Buat akun"}</Button>
      </form>
    </div>
  );
}
