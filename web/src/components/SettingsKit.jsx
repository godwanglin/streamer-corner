import { useRef, useState } from "react";
import { Check, ChevronDown, CircleAlert, CircleCheck, CloudCheck, Info, LoaderCircle } from "lucide-react";
import { Button } from "./Button.jsx";

// Building blocks for the settings panels (TTS donasi, TTS komentar, Musik), so they all read
// the same way: a big on/off at the top, a short "is it ready?" list, then cards that each
// answer one question in plain words, and a save bar that follows the scroll.

// Hero: the main switch of a feature, with one sentence of what it does.
export function Hero({ icon: Icon, title, desc, checked, onChange, disabled, children }) {
  return (
    <div className={"sk-hero" + (checked ? " on" : "")}>
      <span className="sk-hero-icon" aria-hidden>{Icon && <Icon size={24} />}</span>
      <div className="sk-hero-text">
        <b>{title}</b>
        <span>{desc}</span>
      </div>
      <label className="sk-hero-switch">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={title} />
        <em>{checked ? "Aktif" : "Mati"}</em>
      </label>
      {children && <div className="sk-hero-extra">{children}</div>}
    </div>
  );
}

// Checklist: what is ready and what still needs doing. items: [{ ok, text, warn? }]
export function Checklist({ items }) {
  const shown = items.filter(Boolean);
  if (!shown.length) return null;
  return (
    <ul className="sk-check">
      {shown.map((it, i) => (
        <li key={i} className={it.ok ? "ok" : it.warn ? "warn" : "todo"}>
          {it.ok ? <CircleCheck size={16} aria-hidden /> : <CircleAlert size={16} aria-hidden />}
          <span>{it.text}</span>
        </li>
      ))}
    </ul>
  );
}

// Group: one card answering one question. Collapsible ones show `summary` while folded.
export function Group({ icon: Icon, title, desc, summary, collapsible, defaultOpen = true, children, tone }) {
  const [open, setOpen] = useState(defaultOpen);
  const shut = collapsible && !open;
  const Head = collapsible ? "button" : "div";
  return (
    <section className={"sk-group" + (shut ? " shut" : "") + (tone ? ` ${tone}` : "")}>
      <Head className="sk-head" {...(collapsible ? { type: "button", onClick: () => setOpen((o) => !o), "aria-expanded": open } : {})}>
        {Icon && <span className="sk-icon" aria-hidden><Icon size={18} /></span>}
        <span className="sk-title">
          <b>{title}</b>
          {(shut ? summary : desc) && <span>{shut ? summary : desc}</span>}
        </span>
        {collapsible && <ChevronDown size={18} className="sk-chev" aria-hidden />}
      </Head>
      <div className="sk-fold">
        <div className="sk-body">{children}</div>
      </div>
    </section>
  );
}

// Switch row: a setting that is on or off, with what it means underneath.
export function Switch({ label, help, checked, onChange, disabled }) {
  return (
    <label className={"sk-switch" + (disabled ? " off" : "")}>
      <span className="sk-switch-text">
        <b>{label}</b>
        {help && <span>{help}</span>}
      </span>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

// Slider with the value written the way people say it ("8 detik", "Normal").
export function Slider({ label, help, value, min, max, step = 1, format, onChange, disabled }) {
  const p = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <label className="sk-slider">
      <span className="sk-slider-top">
        <b>{label}</b>
        <output>{format ? format(value) : value}</output>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        style={{ "--p": `${p}%` }} onChange={(e) => onChange(Number(e.target.value))} />
      {help && <span className="sk-help">{help}</span>}
    </label>
  );
}

// Choice: pick one of a few options shown as small cards. options: [{ value, label, desc, icon }]
export function Choice({ label, value, options, onChange }) {
  return (
    <div className="sk-field">
      {label && <span className="sk-label">{label}</span>}
      <div className="sk-choice" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={value === o.value}
            className={value === o.value ? "on" : ""} onClick={() => onChange(o.value)}>
            {o.icon && <o.icon size={18} aria-hidden />}
            <span>
              <b>{o.label}</b>
              {o.desc && <em>{o.desc}</em>}
            </span>
            {value === o.value && <Check size={16} className="sk-choice-check" aria-hidden />}
          </button>
        ))}
      </div>
    </div>
  );
}

// Field: a label above any control, with help text under it.
export function Field({ label, help, children }) {
  return (
    <div className="sk-field">
      {label && <span className="sk-label">{label}</span>}
      {children}
      {help && <span className="sk-help">{help}</span>}
    </div>
  );
}

// Note: a short tip or warning inside a card.
export function Note({ children, tone = "info" }) {
  return (
    <p className={`sk-note ${tone}`}>
      {tone === "info" ? <Info size={15} aria-hidden /> : <CircleAlert size={15} aria-hidden />}
      <span>{children}</span>
    </p>
  );
}

// SaveBar: follows the scroll; says whether there is anything unsaved.
export function SaveBar({ dirty, busy, onSave, onReset, msg, children }) {
  return (
    <div className={"sk-save" + (dirty ? " dirty" : "")}>
      <span className="sk-save-state">
        {busy ? <><LoaderCircle size={16} className="spin" aria-hidden /> Menyimpan…</>
          : dirty ? <><CircleAlert size={16} aria-hidden /> Ada perubahan yang belum disimpan</>
          : <><CloudCheck size={16} aria-hidden /> Semua tersimpan</>}
      </span>
      {msg?.text && <span className={"sk-save-msg " + (msg.ok ? "ok-text" : "note")}>{msg.text}</span>}
      <span className="sk-save-actions">
        {children}
        {dirty && onReset && <Button variant="secondary" size="sm" onClick={onReset} disabled={busy}>Batalkan</Button>}
        <Button variant="success" size="sm" onClick={onSave} disabled={busy || !dirty}>{dirty ? "Simpan" : "Tersimpan"}</Button>
      </span>
    </div>
  );
}

// AutoSaved: the badge for panels that save by themselves.
export function AutoSaved({ state }) {
  return (
    <span className={"autosave " + (state === "error" ? "err" : state === "saving" ? "busy" : "ok")}>
      {state === "saving" ? <><LoaderCircle size={16} className="spin" aria-hidden /> Menyimpan…</>
        : state === "error" ? <>Gagal menyimpan</>
        : <><CloudCheck size={16} aria-hidden /> Tersimpan otomatis</>}
    </span>
  );
}

// "1 menit 30 detik", "45 detik", "5 menit"
export function duration(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (!m) return `${s} detik`;
  return s ? `${m} menit ${s} detik` : `${m} menit`;
}

// speech speed in words
export function speedWord(v) {
  if (v < 80) return `${v}% · pelan`;
  if (v < 95) return `${v}% · agak pelan`;
  if (v <= 105) return `${v}% · normal`;
  if (v <= 120) return `${v}% · agak cepat`;
  return `${v}% · cepat`;
}

// SentenceField: the sentence that is read out, with buttons that insert {nama}, {pesan}, ...
// at the cursor and a preview of how it sounds. chips: [[token, label]], extra: same for tags.
export function SentenceField({ label = "Kalimat yang dibacakan", value, max, chips, extra, extraLabel, onChange, preview, help }) {
  const ref = useRef(null);
  const insert = (token) => {
    const el = ref.current;
    const at = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? at;
    onChange((value.slice(0, at) + token + value.slice(end)).slice(0, max));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };
  return (
    <div className="sk-field">
      <span className="sk-label">{label}</span>
      <input ref={ref} value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} />
      <div className="ds-chips">
        <span>Sisipkan:</span>
        {chips.map(([t, l]) => <button key={t} type="button" className="ds-chip" onClick={() => insert(t)}>{l}</button>)}
      </div>
      {extra?.length > 0 && (
        <div className="ds-chips">
          <span>{extraLabel}:</span>
          {extra.map((t) => <button key={t} type="button" className="ds-chip tag" onClick={() => insert(t + " ")}>{t}</button>)}
        </div>
      )}
      {preview && <div className="sk-preview"><span>Contoh yang terdengar</span><q>{preview}</q></div>}
      {help && <span className="sk-help">{help}</span>}
    </div>
  );
}
