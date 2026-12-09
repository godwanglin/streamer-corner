import { useEffect, useRef } from "react";

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

// Live events for one overlay (gifts, layout changes) by long-polling: each request
// waits on the server until something happens (max ~25 s) and the next one starts
// straight away. Complete responses pass through proxies that would hold a stream
// (Cloudflare quick tunnels buffer SSE until it ends). 404 = the link is no longer valid.
// handlers: { onGift, onDonation, onLayout, onState, onRevoked }. onState carries the game's numbers
// (wins, target, jail end time) whenever the game server reports a change.
// opts.editor: the panel's editor preview, which never plays sound, so it must not count as an
// open overlay for the song requests (or the panel's mini player would go quiet).
export function useOverlayEvents(token, handlers, opts = {}) {
  const editor = Boolean(opts.editor);
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    if (!token) return undefined;
    const ctrl = new AbortController();
    const { signal } = ctrl;

    (async () => {
      let cursor = null;
      let backoff = 1000;
      while (!signal.aborted) {
        try {
          const q = (cursor === null ? "" : `?after=${cursor}`) + (editor ? (cursor === null ? "?" : "&") + "editor=1" : "");
          // a request a proxy silently dropped would otherwise hang forever: give up after 45 s
          const req = new AbortController();
          const onAbort = () => req.abort();
          signal.addEventListener("abort", onAbort, { once: true });
          const timeout = setTimeout(() => req.abort(), 45000);
          let res;
          try {
            res = await fetch(`/api/overlay/${token}/poll${q}`, { cache: "no-store", signal: req.signal });
          } finally {
            clearTimeout(timeout);
            signal.removeEventListener("abort", onAbort);
          }
          if (res.status === 404) {
            ref.current.onRevoked?.();
            return;
          }
          if (!res.ok) throw new Error(String(res.status));
          const body = await res.json();
          if (Number.isFinite(body.cursor)) cursor = body.cursor;
          backoff = 1000;
          for (const msg of body.events || []) {
            if (msg.type === "gift" && msg.data) ref.current.onGift?.(msg.data);
            else if (msg.type === "donation" && msg.data) ref.current.onDonation?.(msg.data);
            else if (msg.type === "comment" && msg.data) ref.current.onComment?.(msg.data);
            else if (msg.type === "state" && msg.data) ref.current.onState?.(msg.data);
            else if (msg.type === "music" && msg.data) ref.current.onMusic?.(msg.data);
            else if (msg.type === "musicNote" && msg.data) ref.current.onMusicNote?.(msg.data);
            else if (msg.type === "layout") ref.current.onLayout?.();
            else if (msg.type === "revoked") {
              ref.current.onRevoked?.();
              return;
            }
          }
        } catch {
          if (signal.aborted) return;
          await sleep(backoff, signal); // server restarting or network blip: retry, slower each time
          backoff = Math.min(backoff * 2, 15000);
        }
      }
    })();

    return () => ctrl.abort();
  }, [token, editor]);
}
