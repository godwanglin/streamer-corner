import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GripHorizontal, Maximize2, Minimize2, Minus, Pin, PinOff, X } from "lucide-react";

// A window floating over the page: dragged by its title bar, resized from its lower right
// corner, minimized to the taskbar (see Taskbar) or closed with the X (Esc closes the active
// one). Where it sat and how big it was are remembered per `id`, so it opens there again. The
// page under it stays usable. A minimized window stays mounted (hidden), so nothing it shows
// is lost.

const KEY = "bv.float.";
const MIN_W = 360;
const MIN_H = 240;

const read = (id) => {
  try {
    return JSON.parse(localStorage.getItem(KEY + id)) || null;
  } catch {
    return null;
  }
};
const write = (id, v) => {
  try {
    localStorage.setItem(KEY + id, JSON.stringify(v));
  } catch {
    /* private window: not remembered */
  }
};

// keep at least the title bar on screen, and the box no bigger than the window
const fitBox = (b) => {
  const w = Math.min(Math.max(MIN_W, b.w), window.innerWidth - 16);
  const h = Math.min(Math.max(MIN_H, b.h), window.innerHeight - 16);
  return {
    w, h,
    x: Math.min(Math.max(8, b.x), window.innerWidth - w - 8),
    y: Math.min(Math.max(8, b.y), window.innerHeight - h - 8),
  };
};

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const EASE_OUT = "cubic-bezier(0.2, 0.9, 0.25, 1)";
const EASE_IN = "cubic-bezier(0.5, 0, 0.75, 0.3)";

// the transform that shrinks a window onto its taskbar button (or just downwards without one)
function towardTask(el, task) {
  const a = el.getBoundingClientRect();
  const t = task?.getBoundingClientRect();
  if (!t) return "translateY(40px) scale(0.6)";
  const s = Math.max(0.08, t.width / a.width);
  return `translate(${t.left + t.width / 2 - (a.left + a.width / 2)}px, ${t.top + t.height / 2 - (a.top + a.height / 2)}px) scale(${s}, ${Math.max(0.05, t.height / a.height)})`;
}
const pulse = (task) => task?.animate([{ transform: "scale(1)" }, { transform: "scale(1.14)" }, { transform: "scale(1)" }], { duration: 320, easing: EASE_OUT });

export default function FloatingPanel({ id, task, title, icon: Icon, width = 640, z = 800, active = true, minimized = false, pinned = false, onPin, onFocus, onMinimize, onClose, children }) {
  const [box, setBox] = useState(() => fitBox(read(id) || {
    w: width, h: Math.round(window.innerHeight * 0.78),
    x: window.innerWidth - width - 32, y: Math.round(window.innerHeight * 0.1),
  }));
  // expanded to the whole window (the taskbar stays visible); remembered with the box
  const [max, setMax] = useState(() => Boolean(read(id)?.max));
  const drag = useRef(null);
  const root = useRef(null);
  const taskEl = () => (task ? document.querySelector(`.task[data-task="${task}"]`) : null);

  // ---- animations: minimize flies into its taskbar button and back out of it, close shrinks
  // away, full screen grows from the window's box (and back). Reduced motion: none of it.
  const [hid, setHid] = useState(minimized); // really hidden, after the fly-out has played
  const restoring = useRef(false);
  useLayoutEffect(() => {
    const el = root.current;
    if (minimized && !hid) {
      if (!el || calm()) {
        setHid(true);
        return;
      }
      const t = taskEl();
      el.animate([{ transform: "none", opacity: 1 }, { transform: towardTask(el, t), opacity: 0 }], { duration: 300, easing: EASE_IN, fill: "forwards" })
        .finished.then(() => {
          setHid(true);
          pulse(t);
        }).catch(() => {});
    } else if (!minimized && hid) {
      restoring.current = true;
      setHid(false);
    } else if (!minimized && el) {
      el.getAnimations().forEach((a) => a.cancel()); // restored before the fly-out finished
    }
  }, [minimized]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = root.current;
    if (hid || !el) return;
    el.getAnimations().forEach((a) => a.cancel()); // drop a finished fly-out that still holds it
    if (!restoring.current) return;
    restoring.current = false;
    if (calm()) return;
    el.animate([{ transform: towardTask(el, taskEl()), opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 340, easing: EASE_OUT });
  }, [hid]); // eslint-disable-line react-hooks/exhaustive-deps

  const closing = useRef(false);
  const close = () => {
    const el = root.current;
    if (closing.current) return;
    closing.current = true;
    if (!el || calm()) {
      onClose();
      return;
    }
    el.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(10px) scale(0.94)", opacity: 0 }], { duration: 180, easing: EASE_IN, fill: "forwards" })
      .finished.then(onClose, onClose);
  };

  const before = useRef(null);
  const toggleMax = () => {
    if (root.current) before.current = root.current.getBoundingClientRect();
    setMax((m) => !m);
  };
  useLayoutEffect(() => {
    const el = root.current;
    const a = before.current;
    before.current = null;
    if (!el || !a || calm()) return;
    const b = el.getBoundingClientRect();
    const px = (r) => ({ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, right: "auto", bottom: "auto" });
    el.animate([px(a), px(b)], { duration: 320, easing: EASE_OUT });
  }, [max]);

  useEffect(() => write(id, { ...box, max }), [id, box, max]);
  useEffect(() => {
    const onResize = () => setBox((b) => fitBox(b));
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented || !active || minimized) return;
      e.preventDefault();
      close();
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKey);
    };
  });

  // one pointer handler pair for both moving (title bar) and resizing (corner)
  const start = (mode) => (e) => {
    if (e.button !== 0 || max || (mode === "move" && e.target.closest("button"))) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode, x0: e.clientX, y0: e.clientY, b: box };
  };
  const move = (e) => {
    const d = drag.current;
    if (!d) return;
    if (e.buttons === 0) {
      drag.current = null; // the release was missed
      return;
    }
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    setBox(fitBox(d.mode === "move" ? { ...d.b, x: d.b.x + dx, y: d.b.y + dy } : { ...d.b, w: d.b.w + dx, h: d.b.h + dy }));
  };
  const end = () => {
    drag.current = null;
  };
  const handlers = { onPointerMove: move, onPointerUp: end, onPointerCancel: end, onLostPointerCapture: end };

  return createPortal(
    <div ref={root} className={"float" + (active ? " active" : "") + (pinned ? " pinned" : "")} role="dialog" aria-label={title} hidden={hid}
      style={max ? { zIndex: z } : { left: box.x, top: box.y, width: box.w, height: box.h, zIndex: z }}
      data-max={max || undefined} onPointerDownCapture={() => onFocus?.()}>
      <header className="float-head" onPointerDown={start("move")} {...handlers}
        onDoubleClick={(e) => !e.target.closest("button") && toggleMax()} title={max ? undefined : "Klik dua kali untuk layar penuh"}>
        <GripHorizontal size={16} aria-hidden className="float-grip" />
        {Icon && <Icon size={16} aria-hidden />}
        <b>{title}</b>
        {onPin && (
          <button type="button" className={"float-x float-pin" + (pinned ? " on" : "")} onClick={onPin} aria-pressed={pinned}
            aria-label={pinned ? "Lepas pin" : "Pin selalu di atas"} title={pinned ? "Lepas pin (bisa tertutup halaman lagi)" : "Pin: selalu di atas"}>
            {pinned ? <PinOff size={15} /> : <Pin size={15} />}
          </button>
        )}
        {onMinimize && <button type="button" className="float-x" onClick={onMinimize} aria-label="Minimize" title="Minimize ke taskbar"><Minus size={17} /></button>}
        <button type="button" className="float-x" onClick={toggleMax} aria-label={max ? "Kembalikan ukuran" : "Layar penuh"} title={max ? "Kembalikan ukuran" : "Layar penuh"}>
          {max ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
        <button type="button" className="float-x" onClick={close} aria-label="Tutup" title="Tutup (Esc)"><X size={17} /></button>
      </header>
      <div className="float-body">{children}</div>
      {!max && <span className="float-resize" onPointerDown={start("size")} {...handlers} aria-hidden />}
    </div>,
    document.body,
  );
}

// The bar along the bottom with every open window, like a desktop taskbar: a click restores a
// minimized window, brings another to the front, or minimizes the one already in front.
export function Taskbar({ wins, onClick }) {
  if (!wins.length) return null;
  return createPortal(
    <nav className="taskbar" aria-label="Jendela terbuka">
      {wins.map((w) => {
        const Icon = w.icon;
        return (
          <button key={w.key} type="button" data-task={w.key} className={"task" + (w.active ? " active" : "") + (w.min ? " min" : "")}
            title={w.min ? `Buka ${w.title}` : w.active ? `Minimize ${w.title}` : w.title} onClick={() => onClick(w.key)}>
            {Icon && <Icon size={15} aria-hidden />}<span>{w.title}</span>{w.pin && <Pin size={12} className="task-pin" aria-label="di-pin" />}
          </button>
        );
      })}
    </nav>,
    document.body,
  );
}
