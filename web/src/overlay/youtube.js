import { useEffect, useRef, useState } from "react";

// YouTube's own player API, loaded once per page. A plain autoplay iframe never starts in a
// browser source that was opened in the background; their player does, the way Sociabuzz plays
// its media shares.
let ytApiPromise = null;
export function loadYouTubeApi() {
  if (!ytApiPromise) {
    ytApiPromise = new Promise((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prev?.();
        resolve(window.YT);
      };
      if (window.YT?.Player) {
        resolve(window.YT);
        return;
      }
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      tag.onerror = () => {
        // a blocked or failed load is tried again on the next media share, not cached forever
        tag.remove();
        ytApiPromise = null;
        reject(new Error("youtube api"));
      };
      document.head.appendChild(tag);
    });
  }
  return ytApiPromise;
}


// The picture of a song: the album cover when it came from a Spotify link, else the video's
// thumbnail (big: 320 px wide instead of 120).
export const coverOf = (s, big = false) =>
  s?.cover || (s?.videoId ? `https://i.ytimg.com/vi/${s.videoId}/${big ? "mqdefault" : "default"}.jpg` : "");
export const isSpotify = (s) => s?.source === "spotify" && Boolean(s.cover);

export const mmss = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// seconds into the current song right now, from the server's elapsed time when it was sent
export const positionOf = (st) => {
  if (!st?.current) return 0;
  const ms = st.elapsed + (st.paused ? 0 : Date.now() - st.got);
  return Math.min(st.current.duration, ms / 1000);
};

// Plays the request queue with one YouTube player that follows the server's clock: the right
// song at the right second, paused when the server says so, drift fixed every few seconds.
// gate (optional) is the overlay's donation gate: the music gets quieter while it is busy.
export function useSongPlayer(st, enabled, report, gate) {
  const box = useRef(null);
  const player = useRef(null);
  const ready = useRef(false);
  const loaded = useRef(""); // queue id now in the player
  const stRef = useRef(st);
  stRef.current = st;
  const [ducked, setDucked] = useState(Boolean(gate?.busy));
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!gate) return undefined;
    const on = (busy) => setDucked(busy);
    gate.subs.add(on);
    return () => gate.subs.delete(on);
  }, [gate]);

  // one hidden YouTube player for the widget's life
  useEffect(() => {
    if (!enabled) return undefined;
    let stopped = false;
    loadYouTubeApi().then((YT) => {
      if (stopped || !box.current) return;
      const origin = window.location.origin;
      player.current = new YT.Player(box.current, {
        width: 200, height: 200,
        playerVars: { autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1, iv_load_policy: 3, enablejsapi: 1, origin, widget_referrer: origin },
        events: {
          onReady: () => {
            ready.current = true;
            applyVolume();
            sync(true);
          },
          onStateChange: (e) => {
            setPlaying(e.data === 1 || e.data === 3); // buffering still counts as playing
            const cur = stRef.current?.current;
            if (e.data === 0 && cur && loaded.current === cur.id) report?.(cur.id, "ended");
          },
          onError: () => {
            const cur = stRef.current?.current;
            if (cur && loaded.current === cur.id) report?.(cur.id, "error");
          },
        },
      });
    }).catch(() => {});
    return () => {
      stopped = true;
      ready.current = false;
      loaded.current = "";
      player.current?.destroy?.();
      player.current = null;
    };
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // follow the server: load the new song at the right second, pause/resume, fix drift
  const sync = (force = false) => {
    const p = player.current;
    const s = stRef.current;
    if (!ready.current || !p) return;
    const cur = s?.current;
    if (!cur || !cur.videoId) {
      if (loaded.current) p.stopVideo?.();
      loaded.current = "";
      return;
    }
    const at = positionOf(s);
    if (loaded.current !== cur.id) {
      loaded.current = cur.id;
      p.loadVideoById({ videoId: cur.videoId, startSeconds: at });
      if (s.paused) setTimeout(() => p.pauseVideo?.(), 300);
      return;
    }
    const state = p.getPlayerState?.();
    if (s.paused) {
      if (state === 1) p.pauseVideo();
      return;
    }
    // only a real jump (resumed, or drifted by more than a few seconds) seeks: seeking on every
    // update makes the sound stutter
    const now = p.getCurrentTime?.() ?? at;
    if ((force && Math.abs(now - at) > 1.5) || Math.abs(now - at) > 4) p.seekTo(at, true);
    if (state !== 1 && state !== 3) p.playVideo();
  };

  // A new state arrives with every poll (panel) or event (overlay). Only a different song or a
  // pause/resume needs action right away; the rest is the regular drift check.
  const lastKey = useRef("");
  const songKey = st?.current ? `${st.current.id}|${st.paused ? 1 : 0}` : "";
  useEffect(() => {
    if (!enabled) return;
    const changed = songKey !== lastKey.current;
    lastKey.current = songKey;
    if (changed) sync(true);
  }, [songKey, enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!enabled) return undefined;
    const t = setInterval(() => sync(false), 5000);
    return () => clearInterval(t);
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // volume, quieter while a donation is read out or its video plays
  const volume = Math.max(0, Math.min(100, st?.volume ?? 60));
  // ducked: the overlay is reading a donation out (sent through the server to the panel)
  const quiet = Boolean(st?.duck && (ducked || st?.ducked));
  const volRef = useRef(0);
  volRef.current = quiet ? Math.round(volume * 0.2) : volume;
  const applyVolume = () => {
    const p = player.current;
    if (!ready.current || !p) return;
    p.setVolume?.(volRef.current);
    p.unMute?.();
  };
  useEffect(applyVolume, [volume, quiet]); // eslint-disable-line react-hooks/exhaustive-deps

  // a browser tab that was never clicked may refuse to start sound on its own
  const start = () => {
    const p = player.current;
    if (!p || !ready.current) return;
    p.unMute?.();
    sync(true);
    p.playVideo?.();
  };
  return { box, playing, start, player };
}

