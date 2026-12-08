import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { api } from "./api.js";

const AuthContext = createContext(null);

export function homeFor(me) {
  return me?.role === "admin" ? "/admin" : "/streamers/settings";
}

export function AuthProvider({ children }) {
  // undefined = still checking, null = logged out
  const [me, setMe] = useState(undefined);

  const refresh = useCallback(() => {
    api("/api/auth/me").then(setMe).catch(() => setMe(null));
  }, []);

  useEffect(() => {
    refresh();
    const onUnauthorized = () => setMe(null);
    window.addEventListener("bv:unauthorized", onUnauthorized);
    return () => window.removeEventListener("bv:unauthorized", onUnauthorized);
  }, [refresh]);

  const logout = useCallback(async () => {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    setMe(null);
  }, []);

  return <AuthContext.Provider value={{ me, setMe, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}

export function RequireAuth({ children, admin = false }) {
  const { me } = useAuth();
  const location = useLocation();
  if (me === undefined) return <div className="loading">Memuat…</div>;
  if (!me) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (admin && me.role !== "admin") return <Navigate to="/streamers/settings" replace />;
  return children;
}
