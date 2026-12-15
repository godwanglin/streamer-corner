import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, CloudCheck, Heart, LoaderCircle, LogIn, MessageSquareText, Plus, Share2, Smile, Sparkles, Star, Trash2, UserPlus, Users } from "lucide-react";
import { api } from "../api.js";
import { ActionSelect, ParamInput, PowerInput } from "../components/Dropdown.jsx";
import { Button } from "../components/Button.jsx";

// Everything a viewer does in the LIVE besides gifts, each able to run a game action. The
// server keeps a limit per viewer for each kind (see livetriggers.go); the hint says which.
const TRIGGER_KINDS = [
  { kind: "follow", Icon: UserPlus, label: "Follow", hint: "Penonton follow kamu. Dihitung sekali per penonton tiap live, jadi follow-unfollow tidak bisa dipakai untuk spam." },
  { kind: "share", Icon: Share2, label: "Share", hint: "Penonton membagikan live kamu. Penonton yang sama baru dihitung lagi setelah 5 menit." },
  { kind: "like", Icon: Heart, label: "Tap-tap", hint: "Setiap jumlah tap ini tercapai, dari semua penonton digabung.", every: { label: "Setiap", unit: "tap", def: 500, min: 10 } },
  { kind: "join", Icon: LogIn, label: "Penonton masuk", hint: "Penonton bergabung ke live. Sekali per penonton tiap live. Saat ramai bisa sering sekali, jadi beri jeda.", cooldown: 30 },
  { kind: "subscribe", Icon: Star, label: "Subscribe", hint: "Penonton berlangganan (subscribe) ke kamu." },
  { kind: "emote", Icon: Smile, label: "Emote", hint: "Subscriber mengirim emote di komentar. Penonton yang sama baru dihitung lagi setelah 30 detik." },
  { kind: "keyword", Icon: MessageSquareText, label: "Kata di komentar", hint: "Komentar yang berisi kata ini, huruf besar-kecil sama saja. Penonton yang sama baru dihitung lagi setelah 30 detik.", word: true },
  { kind: "viewers", Icon: Users, label: "Jumlah penonton", hint: "Sekali per live, saat penonton yang menonton bersamaan mencapai angka ini.", every: { label: "Saat mencapai", unit: "penonton", def: 100, min: 2 } },
];
const kindOf = (k) => TRIGGER_KINDS.find((x) => x.kind === k);

function NumberBox({ value, min, max, unit, onChange, label }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label className="trig-num">
      {label && <span>{label}</span>}
      <input inputMode="numeric" value={text} onChange={(e) => setText(e.target.value.replace(/[^\d]/g, "").slice(0, 7))}
        onBlur={() => {
          const n = Math.min(max, Math.max(min, Number(text) || min));
          setText(String(n));
          if (n !== value) onChange(n);
        }} />
      {unit && <em>{unit}</em>}
    </label>
  );
}

export default function LiveTriggers({ gameId = "bloxvacuum", gameName = "game", follow = false, onPending, actions, online }) {
  const q = `?game=${encodeURIComponent(gameId)}`;
  const [items, setItems] = useState(null);
  const [save, setSave] = useState("saved");
  const [msg, setMsg] = useState({ text: "", ok: true });
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState(() => new Set()); // rules shown with their settings
  const toggleOpen = (id) => setOpen((o) => {
    const n = new Set(o);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const savedKey = useRef("");

  useEffect(() => {
    api(`/api/streamer/live-triggers${q}`).then((r) => {
      setItems(r.items);
      savedKey.current = JSON.stringify(r.items);
    }).catch((e) => setMsg({ text: e.message, ok: false }));
  }, [q]);

  useEffect(() => { onPending?.(Boolean(items && JSON.stringify(items) !== savedKey.current)); }, [items, save, onPending]);

  // saved by itself a moment after the last change
  useEffect(() => {
    if (!items || JSON.stringify(items) === savedKey.current) return undefined;
    setSave("saving");
    const t = setTimeout(async () => {
      try {
        await api(`/api/streamer/live-triggers${q}`, { method: "PUT", body: { items } });
        // what was sent counts as saved; the list is not replaced, so a word being typed keeps
        // its spaces until the next load shows the cleaned one
        savedKey.current = JSON.stringify(items);
        setSave("saved");
        setMsg((m) => (m.ok ? m : { text: "", ok: true }));
      } catch (e) {
        setSave("error");
        setMsg({ text: e.message, ok: false });
      }
    }, 700);
    return () => clearTimeout(t);
  }, [items, q]);

  const actionOf = (id) => actions.find((a) => a.id === id);
  const patch = (id, p) => setItems((list) => list.map((t) => (t.id === id ? { ...t, ...p } : t)));
  const add = (k) => {
    const meta = kindOf(k);
    const id = Math.random().toString(36).slice(2, 10);
    setItems((list) => [...list, {
      id, kind: k, on: true, action: actions.some((a) => a.id === "Kotoran") ? "Kotoran" : actions[0].id, value: 0, power: 0, cooldown: meta.cooldown ?? 0,
      ...(meta.every ? { every: meta.every.def } : {}), ...(meta.word ? { word: gameId === "bloxvacuum" ? "!banjir" : "!efek" } : {}),
    }]);
    setPicking(false);
    setOpen((o) => new Set(o).add(id)); // a new rule opens, ready to set
    setMsg({ text: "", ok: true });
  };
  const test = async (t) => {
    try {
      await api(`/api/streamer/live-triggers/test${q}`, { method: "POST", body: { id: t.id } });
      setMsg({ text: `Tes "${kindOf(t.kind)?.label}" masuk antrean ${gameName}.`, ok: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    }
  };

  if (!items) return <section className="panel"><p className="dim">{msg.text || "Memuat…"}</p></section>;
  const dirty = JSON.stringify(items) !== savedKey.current;

  return (
    <section className="panel gift-panel">
      <div className="panel-head trig-head">
        <h2><Sparkles size={18} aria-hidden /> Interaksi live lainnya <span className="count">{items.length}</span></h2>
        <span className={"autosave " + (save === "error" ? "err" : save === "saving" ? "busy" : "ok")}>
          {save === "saving" ? <><LoaderCircle size={16} className="spin" aria-hidden /> Menyimpan…</>
            : save === "error" ? <>Gagal menyimpan</> : <><CloudCheck size={16} aria-hidden /> Tersimpan otomatis</>}
        </span>
        {!picking && <Button variant="success" onClick={() => setPicking(true)} disabled={items.length >= 40}><Plus size={16} aria-hidden /> Tambah</Button>}
      </div>
      <p className="hint">Selain gift, follow, share, tap-tap, dan lainnya juga bisa memicu efek di game. Semuanya hanya jalan saat kamu sedang di dalam game.</p>

      {picking && (
        <div className="trig-pick">
          <span className="field-label">Kalau penonton…</span>
          <div className="trig-kinds">
            {TRIGGER_KINDS.map(({ kind, Icon, label, hint }) => (
              <button key={kind} type="button" className="trig-kind" onClick={() => add(kind)} title={hint}>
                <span className="source-ico"><Icon size={19} /></span>
                <span><b>{label}</b><em>{hint}</em></span>
              </button>
            ))}
          </div>
          <Button variant="secondary" size="sm" onClick={() => setPicking(false)}>Batal</Button>
        </div>
      )}

      {items.length === 0 && !picking && (
        <div className="empty-state compact">
          <div className="empty-icon" aria-hidden><Sparkles size={24} /></div>
          <span><b>Belum ada interaksi lain</b><span className="dim">Klik “Tambah”, lalu pilih misalnya Follow atau Tap-tap.</span></span>
        </div>
      )}

      <div className="rules">
        {items.map((t) => {
          const meta = kindOf(t.kind) || TRIGGER_KINDS[0];
          const act = actionOf(t.action);
          const isOpen = open.has(t.id);
          const num = (n) => Number(n || 0).toLocaleString("id-ID");
          const when = t.kind === "like" ? `Setiap ${num(t.every)} tap`
            : t.kind === "viewers" ? `Saat ${num(t.every)} penonton`
            : t.kind === "keyword" ? `Komentar berisi “${t.word || "…"}”` : meta.label;
          const amount = (act?.param ? (follow && !t.value ? " · ikut game" : ` ${num(t.value || act.param.default)} ${act.param.unit}`) : "")
            + (act?.power && t.power ? ` · power ${String(t.power).replace(".", ",")}` : "");
          const actName = (act?.label || t.action).replace(/^[^\p{L}\p{N}]+/u, "");
          return (
            <div className={"trig-row" + (t.on ? "" : " off") + (isOpen ? " open" : "")} key={t.id}>
              <div className="trig-sum" role="button" tabIndex={0} aria-expanded={isOpen} onClick={() => toggleOpen(t.id)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget && (e.preventDefault(), toggleOpen(t.id))}>
                <span className="trig-ico"><meta.Icon size={17} /></span>
                <span className="trig-title">
                  <b>{t.kind === "keyword" || t.kind === "like" || t.kind === "viewers" ? when : meta.label}</b>
                  <em><ArrowRight size={12} aria-hidden /> {actName}{amount}{t.cooldown ? ` · jeda ${t.cooldown} dtk` : ""}</em>
                </span>
                <label className="toggle trig-switch" title={t.on ? "Matikan" : "Nyalakan"} onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" checked={t.on} aria-label={t.on ? "Aktif" : "Mati"} onChange={(e) => patch(t.id, { on: e.target.checked })} />
                </label>
                <ChevronDown size={18} className="trig-chev" aria-hidden />
              </div>
              <div className="trig-more"><div className="trig-more-inner">
                <p className="dim trig-hint">{meta.hint}</p>
                <div className="trig-fields">
                  {meta.every && (
                    <div className="trig-field">
                      <span className="field-label">{meta.every.label}</span>
                      <NumberBox unit={meta.every.unit} value={t.every} min={meta.every.min} max={1_000_000} onChange={(every) => patch(t.id, { every })} />
                    </div>
                  )}
                  {meta.word && (
                    <div className="trig-field">
                      <span className="field-label">Kata di komentar</span>
                      <input className="trig-word" maxLength={30} value={t.word ?? ""} placeholder={gameId === "bloxvacuum" ? "!banjir" : "!efek"} onChange={(e) => patch(t.id, { word: e.target.value })} />
                    </div>
                  )}
                  <div className="trig-field trig-effect">
                    <span className="field-label">Efek di game</span>
                    <div className="trig-effect-row">
                      <ActionSelect compact actions={actions} value={t.action} onChange={(action) => patch(t.id, { action, value: 0, power: 0 })} />
                      {act?.param && <ParamInput key={t.action} compact param={act.param} value={t.value ?? 0} follow={follow} onChange={(value) => patch(t.id, { value })} />}
                      {act?.power && <PowerInput key={t.action + "-power"} compact power={act.power} value={t.power ?? 0} onChange={(power) => patch(t.id, { power })} />}
                    </div>
                  </div>
                  <div className="trig-field">
                    <span className="field-label">Jeda</span>
                    <NumberBox unit="detik" value={t.cooldown} min={0} max={3600} onChange={(cooldown) => patch(t.id, { cooldown })} />
                  </div>
                </div>
                <div className="trig-actions">
                  <Button variant="secondary" size="sm" disabled={dirty || !online}
                    title={dirty ? "Tunggu tersimpan dulu" : !online ? "Masuk ke game Roblox dulu supaya tes bisa diterima" : "Jalankan sekali di game"}
                    onClick={() => test(t)}>Tes</Button>
                  <Button variant="secondary" size="sm" className="trig-del" onClick={() => setItems((list) => list.filter((x) => x.id !== t.id))}><Trash2 size={14} aria-hidden /> Hapus</Button>
                </div>
              </div></div>
            </div>
          );
        })}
      </div>
      {msg.text && <p className={msg.ok ? "ok-text" : "note"}>{msg.text}</p>}
    </section>
  );
}
