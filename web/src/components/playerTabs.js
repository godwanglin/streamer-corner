import { useCallback, useEffect, useRef, useState } from "react";

// Several panel tabs of the same site share one song player:
//  - Web Locks pick the one tab that plays (the lock holder). Closing it hands the lock, and the
//    music, to another open tab by itself; "Putar di tab ini" takes it over (steal).
//  - A BroadcastChannel carries the small messages between the tabs: who is playing, where each
//    window sits on the screen, and a chip dragged out of one window into another one next to it.
// Browsers without either API simply play in every tab, as before.

export const TAB_ID = Math.random().toString(36).slice(2, 10);
const LOCK = "bv-music-player";
const chan = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("bv-music") : null;
const hasLocks = typeof navigator !== "undefined" && Boolean(navigator.locks?.request);

export const tabsSupported = Boolean(chan && hasLocks);

export const post = (msg) => {
  try {
    chan?.postMessage({ ...msg, from: TAB_ID });
  } catch {
    /* a closed channel: nothing to tell */
  }
};

// Messages from the other tabs (never this tab's own; ones addressed to another tab are skipped).
export function useTabMessages(fn) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!chan) return undefined;
    const on = (e) => {
      const m = e.data;
      if (!m || m.from === TAB_ID || (m.to && m.to !== TAB_ID)) return;
      ref.current(m);
    };
    chan.addEventListener("message", on);
    return () => chan.removeEventListener("message", on);
  }, []);
}

// This window's page area in screen coordinates, to find which window a dragged chip is over.
export function geometry() {
  const border = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
  return {
    left: window.screenX + border,
    top: window.screenY + Math.max(0, window.outerHeight - window.innerHeight - border),
    w: window.innerWidth,
    h: window.innerHeight,
    visible: document.visibilityState === "visible",
  };
}

// leader: this tab holds the player lock and is the one that plays. takeOver() steals it.
export function usePlayerLock() {
  const [leader, setLeader] = useState(!tabsSupported);
  const s = useRef({ alive: true, release: null, ac: null });

  const ask = useCallback((steal) => {
    const cur = s.current;
    if (!tabsSupported || !cur.alive) return;
    cur.ac?.abort(); // a waiting request of this tab is replaced
    const ac = new AbortController();
    cur.ac = ac;
    const opts = steal ? { steal: true } : { signal: ac.signal };
    navigator.locks
      .request(LOCK, opts, () => new Promise((resolve) => {
        if (cur.ac !== ac || !cur.alive) {
          resolve();
          return;
        }
        cur.release = resolve; // held until this tab closes or another tab steals it
        setLeader(true);
      }))
      .catch(() => {}) // stolen by another tab, or the wait was cancelled
      .finally(() => {
        if (cur.ac !== ac) return; // replaced by a newer request of this tab
        cur.ac = null;
        cur.release = null;
        setLeader(false);
        if (cur.alive) setTimeout(() => ask(false), 50); // queue up again for when it is free
      });
  }, []);

  useEffect(() => {
    const cur = s.current;
    cur.alive = true;
    ask(false);
    return () => {
      cur.alive = false;
      cur.ac?.abort();
      cur.release?.();
    };
  }, [ask]);

  const takeOver = useCallback(() => ask(true), [ask]);
  return { leader, takeOver };
}
