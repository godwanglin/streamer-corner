import { useEffect } from "react";
import { createCommentSpeaker } from "../overlay/commentSpeaker.js";

// "TTS komentar → Diputar di: Panel": the panel tab that plays the music (the player lock
// holder) also reads the live comments aloud, so OBS / TikTok LIVE Studio stays silent and
// picks the sound up with the rest of the desktop audio. Other tabs do nothing.
export function usePanelComments(leader) {
  useEffect(() => {
    if (!leader) return undefined;
    let alive = true;
    let ctrl = null;
    let timer = null;
    let busy = false;
    const sp = createCommentSpeaker({ isBusy: () => busy, caption: false });

    const get = async (after) => {
      ctrl = new AbortController();
      const q = after == null ? "" : `?after=${after}`;
      const r = await fetch(`/api/streamer/tts/comments/poll${q}`, { credentials: "same-origin", cache: "no-store", signal: ctrl.signal });
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    };
    const loop = async (after) => {
      if (!alive) return;
      try {
        const d = await get(after);
        if (!alive) return;
        if (Boolean(d.busy) !== busy) {
          busy = Boolean(d.busy);
          sp.gate(busy);
        }
        if (!d.on) {
          timer = setTimeout(() => loop(null), 15000); // switched off or played on the overlay
          return;
        }
        if (after != null) for (const ev of d.events || []) if (ev?.data) sp.push(ev.data);
        loop(d.cursor);
      } catch {
        if (alive) timer = setTimeout(() => loop(null), 5000);
      }
    };
    loop(null);
    return () => {
      alive = false;
      ctrl?.abort();
      clearTimeout(timer);
      sp.destroy();
    };
  }, [leader]);
}
