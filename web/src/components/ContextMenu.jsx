import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// A right-click menu like a desktop app's. items: { label, icon: LucideIcon, hint, danger,
// disabled, onSelect } or "-" for a separator. Opens at (x, y), stays inside the window, and
// closes on Esc, a click elsewhere, scrolling or resizing. Arrow keys and Enter work too.
export default function ContextMenu({ x, y, items, onClose }) {
  const ref = useRef(null);
  const [at, setAt] = useState({ left: x, top: y });
  const [active, setActive] = useState(-1);
  const usable = items.map((it, i) => (it !== "-" && !it.disabled ? i : -1)).filter((i) => i >= 0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setAt({
      left: Math.max(6, Math.min(x, window.innerWidth - r.width - 6)),
      top: Math.max(6, y + r.height > window.innerHeight - 6 ? y - r.height : y),
    });
    el.focus();
  }, [x, y]);

  useEffect(() => {
    const close = () => onClose();
    const onDown = (e) => {
      if (!ref.current?.contains(e.target)) onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("blur", close);
    };
  }, [onClose]);

  const pick = (it) => {
    if (!it || it === "-" || it.disabled) return;
    onClose();
    it.onSelect?.();
  };

  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!usable.length) return;
      const k = usable.indexOf(active);
      const next = e.key === "ArrowDown" ? (k + 1) % usable.length : (k <= 0 ? usable.length - 1 : k - 1);
      setActive(usable[next]);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick(items[active]);
    }
  };

  return createPortal(
    <div ref={ref} className="ctx" role="menu" tabIndex={-1} style={at} onKeyDown={onKey}
      onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) => {
        if (it === "-") return <div key={"s" + i} className="ctx-sep" role="separator" />;
        const Icon = it.icon;
        return (
          <button key={i} type="button" role="menuitem" disabled={it.disabled}
            className={"ctx-item" + (it.danger ? " danger" : "") + (i === active ? " active" : "")}
            onPointerEnter={() => setActive(i)} onClick={() => pick(it)}>
            <span className="ctx-ico">{Icon && <Icon size={15} aria-hidden />}</span>
            <span className="ctx-label">{it.label}</span>
            {it.hint && <kbd>{it.hint}</kbd>}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
