import { useEffect, useState } from "react";
import { api } from "./api.js";

// Is the streamer's Roblox account in a game server right now? Polls every 10 s while the
// tab is visible, and again as soon as it becomes visible.
export function useStreamerStatus() {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    let alive = true;
    let timer;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      api("/api/streamer/status")
        .then((s) => alive && setStatus(s))
        .catch(() => {});
    };
    load();
    timer = setInterval(load, 10000);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);
  return status;
}

export function RobloxBadge({ status }) {
  if (!status) return <span className="presence wait">Mengecek…</span>;
  if (!status.linked) return <span className="presence off">Roblox belum dihubungkan</span>;
  return status.robloxOnline ? (
    <span className="presence on" title={`Server ${status.server}`}>
      <i /> {status.robloxUsername} ada di server game
    </span>
  ) : (
    <span className="presence off">
      <i /> {status.robloxUsername} belum masuk game
    </span>
  );
}

// Is the streamer's TikTok account live right now? The server asks TikTok at most every 45 s.
export function TikTokLiveBadge({ status }) {
  if (!status) return <span className="presence wait">Mengecek…</span>;
  const t = status.tiktok;
  if (!status.tiktokUsername || !t) return <span className="presence off">TikTok belum diisi</span>;
  if (t.failed && !t.live) return <span className="presence wait" title="TikTok tidak bisa dicek sekarang, dicoba lagi otomatis">Belum bisa dicek</span>;
  const at = t.checked ? new Date(t.checked).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) : "";
  return t.live ? (
    <a className="presence live" href={`https://www.tiktok.com/@${encodeURIComponent(status.tiktokUsername)}/live`} target="_blank" rel="noreferrer" title={`Dicek ${at}`}>
      <i /> LIVE sekarang
    </a>
  ) : (
    <span className="presence off" title={`Dicek ${at}`}><i /> Tidak sedang live</span>
  );
}
