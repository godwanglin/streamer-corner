import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, RequireAuth, homeFor, useAuth } from "./auth.jsx";
import Layout from "./pages/Layout.jsx";
import Login from "./pages/Login.jsx";
import { AccountSettings, AppearanceSettings, DonationSettings } from "./pages/Settings.jsx";
import Interactions from "./pages/Interactions.jsx";
import AdminDashboard from "./pages/AdminDashboard.jsx";
import LiveLogs from "./pages/LiveLogs.jsx";
import Overlays from "./pages/Overlays.jsx";
import Live from "./pages/Live.jsx";
import { MusicPage, TtsPage } from "./pages/Sound.jsx";

// loaded on demand: the editor is big, and the overlay page is all a browser source needs
const OverlayEditor = lazy(() => import("./pages/OverlayEditor.jsx"));
const DonationStyleEditor = lazy(() => import("./pages/DonationStyleEditor.jsx"));
const OverlayPage = lazy(() => import("./overlay/OverlayPage.jsx"));
import "./index.css";
import "./theme-standard.css";

function Home() {
  const { me } = useAuth();
  if (me === undefined) return <div className="loading">Memuat…</div>;
  return <Navigate to={me ? homeFor(me) : "/login"} replace />;
}

// The panel needs a login; the overlay page (a browser source) must not even ask for one.
function Panel() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route
          element={
            <RequireAuth>
              <Layout />
            </RequireAuth>
          }
        >
          <Route path="/streamers/settings" element={<Navigate to="/streamers/settings/account" replace />} />
          <Route path="/streamers/settings/account" element={<AccountSettings />} />
          <Route path="/streamers/settings/donations" element={<DonationSettings />} />
          <Route path="/streamers/settings/appearance" element={<AppearanceSettings />} />
          <Route path="/streamers/settings/interactions" element={<Interactions />} />
          <Route path="/streamers/overlays" element={<Overlays />} />
          <Route path="/streamers/live" element={<Live />} />
          <Route path="/streamers/tts" element={<TtsPage />} />
          <Route path="/streamers/music" element={<MusicPage />} />
          <Route path="/streamers/overlays/donation-styles/:sid" element={<Suspense fallback={<div className="loading">Memuat…</div>}><DonationStyleEditor /></Suspense>} />
          <Route path="/streamers/overlays/:id" element={<Suspense fallback={<div className="loading">Memuat…</div>}><OverlayEditor /></Suspense>} />
          <Route
            path="/admin"
            element={
              <RequireAuth admin>
                <AdminDashboard />
              </RequireAuth>
            }
          />
          <Route
            path="/admin/live-logs"
            element={
              <RequireAuth admin>
                <LiveLogs />
              </RequireAuth>
            }
          />
        </Route>
        <Route path="*" element={<Home />} />
      </Routes>
    </AuthProvider>
  );
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/overlay/:token" element={<Suspense fallback={null}><OverlayPage /></Suspense>} />
        <Route path="*" element={<Panel />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
