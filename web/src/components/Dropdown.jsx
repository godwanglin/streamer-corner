import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Bot, Check, Flame, HeartCrack, Lock, LockOpen, RefreshCw, RotateCcw, Sparkles, Trash2, Trophy, Waves, Zap } from "lucide-react";

const dots = (n) => n.toLocaleString("id-ID");

// Shared popover behaviour: open/close, outside click, Escape, arrow-key highlight.
function useDropdown(count, onPick) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef(null);
  const list = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (root.current && !root.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  useEffect(() => {
    if (!open || !list.current) return;
    list.current.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const onKeyDown = (e) => {
    if (!open) {
      if (["ArrowDown", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(count - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (count > 0) onPick(active);
    }
  };

  return { open, setOpen, active, setActive, root, list, onKeyDown };
}

const Chevron = () => (
  <svg className="dd-chev" width="14" height="14" viewBox="0 0 16 16" aria-hidden>
    <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

// The game catalog labels still start with an emoji (the game shows those); the panel draws its own icon.
const ACTION_ICONS = { Kotoran: Trash2, Helper: Bot, Boost2: Zap, Boost3: Flame, WinAdd: Trophy, WinRemove: HeartCrack,
  Jail: Lock, Unjail: LockOpen, Flood: Waves, ResetDirt: RefreshCw };
export function ActionIcon({ id, size = 18 }) {
  const I = ACTION_ICONS[id] || Sparkles;
  return <I size={size} strokeWidth={2.2} aria-hidden />;
}
export const actionText = (label) => {
  const [first, ...rest] = label.split(" ");
  return /\p{Extended_Pictographic}/u.test(first) ? rest.join(" ") : label;
};

// ------------------------------------------------------------------ action

export function ActionSelect({ actions, value, onChange, compact = false }) {
  const index = Math.max(0, actions.findIndex((a) => a.id === value));
  const pick = (i) => {
    onChange(actions[i].id);
    dd.setOpen(false);
  };
  const dd = useDropdown(actions.length, pick);
  const id = useId();
  const current = actions.find((a) => a.id === value);
  const cur = current ? { text: actionText(current.label) } : null;

  useEffect(() => {
    if (dd.open) dd.setActive(index);
  }, [dd.open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={"dd" + (compact ? " compact" : "")} ref={dd.root}>
      <button type="button" className={"dd-trigger" + (dd.open ? " open" : "")} aria-haspopup="listbox" aria-expanded={dd.open}
        aria-controls={id} onClick={() => dd.setOpen(!dd.open)} onKeyDown={dd.onKeyDown}>
        {cur ? (
          <span className="dd-value">
            <span className="act-icon"><ActionIcon id={current.id} /></span>
            <span className="dd-text">
              <b>{cur.text}</b>
              {!compact && <small>{current.detail}</small>}
            </span>
          </span>
        ) : (
          <span className="dd-placeholder">Pilih efek…</span>
        )}
        <Chevron />
      </button>
      {dd.open && (
        <div className="dd-panel" role="listbox" id={id} ref={dd.list}>
          {actions.map((a, i) => {
            const l = { text: actionText(a.label) };
            return (
              <div key={a.id} data-i={i} role="option" aria-selected={a.id === value}
                className={"dd-option" + (i === dd.active ? " active" : "") + (a.id === value ? " selected" : "")}
                onPointerEnter={() => dd.setActive(i)} onClick={() => pick(i)}>
                <span className="act-icon"><ActionIcon id={a.id} /></span>
                <span className="dd-text"><b>{l.text}</b><small>{a.param ? `${a.detail} · atur jumlah` : a.detail}</small></span>
                {a.id === value && <span className="dd-check"><Check size={16} strokeWidth={2.6} /></span>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ gift

const COIN_FILTERS = [
  { id: "all", label: "Semua", test: () => true },
  { id: "low", label: "1–99", test: (c) => c < 100 },
  { id: "mid", label: "100–999", test: (c) => c >= 100 && c < 1000 },
  { id: "high", label: "1.000+", test: (c) => c >= 1000 },
];
const SHOW = 80;

export function GiftSelect({ gifts, value, onChange, taken }) {
  const [query, setQuery] = useState("");
  const [coin, setCoin] = useState("all");
  const search = useRef(null);
  const id = useId();

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const f = COIN_FILTERS.find((x) => x.id === coin);
    return gifts.filter((g) => !taken.has(g.id) && f.test(g.coins) && (!q || g.name.toLowerCase().includes(q)));
  }, [gifts, query, coin, taken]);
  const shown = results.slice(0, SHOW);

  const pick = (i) => {
    onChange(shown[i]);
    dd.setOpen(false);
  };
  const dd = useDropdown(shown.length, pick);

  useEffect(() => dd.setActive(0), [query, coin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (dd.open) search.current?.focus();
  }, [dd.open]);

  return (
    <div className="dd" ref={dd.root}>
      <button type="button" className={"dd-trigger" + (dd.open ? " open" : "")} aria-haspopup="listbox" aria-expanded={dd.open}
        aria-controls={id} onClick={() => dd.setOpen(!dd.open)} onKeyDown={dd.onKeyDown}>
        {value ? (
          <span className="dd-value">
            <img src={"/" + value.image} alt="" width="32" height="32" />
            <span className="dd-text"><b>{value.name}</b><small>{dots(value.coins)} koin</small></span>
          </span>
        ) : (
          <span className="dd-placeholder">Pilih gift TikTok…</span>
        )}
        <Chevron />
      </button>
      {dd.open && (
        <div className="dd-panel wide">
          <div className="dd-tools">
            <input ref={search} placeholder={`Cari dari ${gifts.length} gift…`} value={query}
              onChange={(e) => setQuery(e.target.value)} onKeyDown={dd.onKeyDown} />
            <div className="chips">
              {COIN_FILTERS.map((f) => (
                <button key={f.id} type="button" className={coin === f.id ? "on" : ""} onClick={() => setCoin(f.id)}>{f.label}</button>
              ))}
            </div>
          </div>
          <div className="dd-scroll" role="listbox" id={id} ref={dd.list}>
            {shown.map((g, i) => (
              <div key={g.id} data-i={i} role="option" aria-selected={value?.id === g.id}
                className={"dd-option" + (i === dd.active ? " active" : "") + (value?.id === g.id ? " selected" : "")}
                onPointerEnter={() => dd.setActive(i)} onClick={() => pick(i)}>
                <img src={"/" + g.image} alt="" width="32" height="32" loading="lazy" />
                <span className="dd-text"><b>{g.name}</b></span>
                <span className="coin">{dots(g.coins)}</span>
              </div>
            ))}
            {shown.length === 0 && <div className="dd-empty">Tidak ada gift yang cocok.</div>}
            {results.length > SHOW && <div className="dd-empty">+{results.length - SHOW} lagi, ketik nama untuk mencari.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ amount per gift

export const fmtSeconds = (n) => {
  if (n < 60) return `${n} dtk`;
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = n % 60;
  return [h && `${h} jam`, m && `${m} mnt`, s && `${s} dtk`].filter(Boolean).join(" ");
};
export const describeParam = (p, n) => (p.unit === "detik" ? fmtSeconds(n) : `${dots(n)} ${p.unit}`);

// The one number an action takes (dirt, seconds). value 0 = the game's default (param.default).
export function ParamInput({ param, value, onChange, compact = false, autoFocus = false }) {
  const shown = value || param.default;
  const [text, setText] = useState(dots(shown));
  const [focused, setFocused] = useState(false);
  const ref = useRef(null);
  const maxDigits = String(param.max).length;

  useEffect(() => {
    if (!focused) setText(dots(shown));
  }, [shown, focused]);

  useEffect(() => {
    if (autoFocus) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [autoFocus]);

  const commit = (raw) => {
    const digits = String(raw).replace(/\D/g, "");
    let n = digits === "" ? param.default : Number(digits);
    n = Math.min(param.max, Math.max(param.min, n));
    onChange(n === param.default ? 0 : n);
    setText(dots(n));
  };

  const custom = value !== 0 && value !== param.default;
  return (
    <div className={"amount" + (compact ? " compact" : "") + (custom ? " custom" : "")}>
      <input ref={ref} inputMode="numeric" aria-label={`Jumlah ${param.unit} per gift`} value={text}
        title={`${dots(param.min)}–${dots(param.max)} ${param.unit}`}
        onFocus={(e) => {
          setFocused(true);
          e.target.select();
        }}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").slice(0, maxDigits);
          setText(digits === "" ? "" : Number(digits).toLocaleString("id-ID"));
        }}
        onBlur={(e) => {
          setFocused(false);
          commit(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }} />
      <span className="amount-unit">
        {param.unit}
        {param.unit === "detik" && shown >= 60 && <em> ({fmtSeconds(shown)})</em>}
      </span>
      {custom && (
        <button type="button" className="amount-reset" title={`Kembalikan ke bawaan (${describeParam(param, param.default)})`}
          onClick={() => onChange(0)}><RotateCcw size={14} aria-hidden /></button>
      )}
      {!compact && <span className="amount-range">maks {describeParam(param, param.max)}</span>}
    </div>
  );
}
