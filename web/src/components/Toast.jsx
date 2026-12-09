import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";

// Small notices that slide in at the top right and leave by themselves ("Link disalin.").
//   toast("Link disalin.")                       ok (green)
//   toast("Gagal menyalin", { tone: "bad" })     bad (red) | info (accent)
// <Toaster /> is mounted once (in Layout). Hovering a toast keeps it; the same text again
// restarts its timer instead of stacking a copy.

const subs = new Set();
let seq = 0;

export function toast(text, { tone = "ok", ms = 2600 } = {}) {
  const t = { id: ++seq, text: String(text), tone, ms };
  subs.forEach((fn) => fn(t));
  return t.id;
}

const ICONS = { ok: CircleCheck, bad: CircleAlert, info: Info };
const MAX = 4;

export function Toaster() {
  const [list, setList] = useState([]); // { id, text, tone, ms, out, bump }

  useEffect(() => {
    const add = (t) =>
      setList((l) => {
        const same = l.find((x) => x.text === t.text && x.tone === t.tone && !x.out);
        if (same) return l.map((x) => (x === same ? { ...x, bump: t.id } : x));
        return [...l, t].slice(-MAX);
      });
    subs.add(add);
    return () => subs.delete(add);
  }, []);

  const leave = (id) => {
    setList((l) => l.map((x) => (x.id === id ? { ...x, out: true } : x)));
    setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), 260);
  };

  return createPortal(
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => <ToastItem key={t.id} t={t} onDone={() => leave(t.id)} />)}
    </div>,
    document.body,
  );
}

function ToastItem({ t, onDone }) {
  const timer = useRef(null);
  const left = useRef(t.ms); // time still to show, kept while the pointer rests on it
  const since = useRef(0);
  const Icon = ICONS[t.tone] || Info;
  const run = () => {
    clearTimeout(timer.current);
    since.current = Date.now();
    timer.current = setTimeout(onDone, left.current);
  };
  const hold = () => {
    clearTimeout(timer.current);
    left.current = Math.max(400, left.current - (Date.now() - since.current));
  };
  useEffect(() => {
    if (t.out) return undefined;
    left.current = t.ms; // new or shown again: the full time
    run();
    return () => clearTimeout(timer.current);
  }, [t.bump, t.out]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`toast ${t.tone}` + (t.out ? " out" : "")} onMouseEnter={hold} onMouseLeave={run}>
      <Icon size={18} className="toast-icon" aria-hidden />
      <span className="toast-text">{t.text}</span>
      <button type="button" className="toast-x" aria-label="Tutup" onClick={onDone}><X size={15} /></button>
      {!t.out && <i className="toast-bar" key={t.bump || t.id} style={{ animationDuration: `${t.ms}ms` }} />}
    </div>
  );
}
