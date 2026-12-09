import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { Check, Coins, HandCoins, Mic, ShieldBan, Smile, Volume2, X, Play, Square, MessageSquareText } from "lucide-react";
import { Checklist, Field, Group, Hero, Note, SaveBar, SentenceField, Slider, Switch, speedWord } from "../components/SettingsKit.jsx";
import { api } from "../api.js";
import { Button } from "../components/Button.jsx";

const LANGS = [["id", "Indonesia"], ["en", "Inggris"], ["", "Semua bahasa"]];
const SORTS = [["score", "Populer"], ["task_count", "Paling dipakai"], ["created_at", "Terbaru"]];
const CHIPS = [["{nama}", "nama donatur"], ["{nominal}", "nominal"], ["{pesan}", "pesan"]];
const SAMPLE = { name: "budi", amount: "lima puluh ribu rupiah", text: "Semangat terus streamingnya bang!" };
const EXPRESSIONS = {
  elevenlabs: ["[excited]", "[happy]", "[laughs]", "[whispers]", "[surprised]", "[sighs]"],
  fish: ["[excited]", "[happy]", "[laughing]", "[whispering]", "[surprised]", "[proud]"],
};
const PROVIDER = { elevenlabs: "ElevenLabs", fish: "Fish Audio" };
const GENDERS = [["", "Semua"], ["female", "Wanita"], ["male", "Pria"]];
const fmt = (n) => Number(n || 0).toLocaleString("id-ID");

// One shared player for voice samples and previews, so only one thing speaks at a time.
function usePlayer() {
  const ref = useRef(null);
  const [playing, setPlaying] = useState("");
  const stop = () => {
    if (ref.current) {
      ref.current.onended = ref.current.onerror = null;
      ref.current.pause();
      ref.current = null;
    }
    setPlaying("");
  };
  const play = (key, src, volume = 1, rate = 1) => {
    if (playing === key) {
      stop();
      return;
    }
    stop();
    const a = new Audio(src);
    a.volume = volume;
    a.playbackRate = rate;
    a.onended = a.onerror = () => {
      if (ref.current === a) {
        ref.current = null;
        setPlaying("");
      }
    };
    ref.current = a;
    setPlaying(key);
    a.play().catch(() => setPlaying(""));
  };
  useEffect(() => stop, []);
  return { playing, play, stop };
}

export function VoicePicker({ provider, current, onPick, onClose }) {
  const eleven = provider === "elevenlabs";
  const [source, setSource] = useState("library");
  const [gender, setGender] = useState("");
  const [q, setQ] = useState("");
  const [lang, setLang] = useState("id");
  const [sort, setSort] = useState("score");
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const player = usePlayer();

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const reqId = useRef(0);
  const fetchPage = async (p, replace) => {
    const id = ++reqId.current; // a slower, older search must not overwrite a newer one
    setBusy(true);
    setErr("");
    try {
      const params = new URLSearchParams({ q: q.trim(), lang, sort, gender, source, page: String(p) });
      const r = await api(`/api/streamer/tts/voices?${params}`);
      if (id !== reqId.current) return;
      setItems((old) => (replace ? r.items : [...old, ...r.items]));
      setPage(p);
      setMore(Boolean(r.hasMore));
    } catch (e) {
      if (id === reqId.current) setErr(e.message);
    } finally {
      if (id === reqId.current) setBusy(false);
    }
  };

  // new search 400 ms after the last keystroke or filter change
  useEffect(() => {
    const t = setTimeout(() => fetchPage(1, true), 400);
    return () => clearTimeout(t);
  }, [q, lang, sort, gender, source]); // eslint-disable-line react-hooks/exhaustive-deps

  return createPortal(
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="vp-modal" role="dialog" aria-modal="true" aria-labelledby="vp-title">
        <div className="modal-head">
          <h2 id="vp-title">Pilih suara TTS</h2>
          <button type="button" className="icon-plain" aria-label="Tutup" onClick={onClose}><X size={18} /></button>
        </div>
        {eleven && (
          <div className="segmented vp-source">
            {[["library", "Voice Library"], ["mine", "Suara saya"]].map(([v, l]) => (
              <button key={v} type="button" className={source === v ? "on" : ""} onClick={() => setSource(v)}>{l}</button>
            ))}
          </div>
        )}
        <div className="vp-filters">
          <input autoFocus value={q} placeholder={eleven ? "Cari suara, misal: narrator, energetic, deep, anime…" : "Cari suara, misal: cewek, narator, anime, berita…"} onChange={(e) => setQ(e.target.value)} />
          {source === "library" && (
          <>
          {eleven && (
            <div className="segmented">
              {GENDERS.map(([v, l]) => <button key={v} type="button" className={gender === v ? "on" : ""} onClick={() => setGender(v)}>{l}</button>)}
            </div>
          )}
          <div className="segmented">
            {LANGS.map(([v, l]) => <button key={v} type="button" className={lang === v ? "on" : ""} onClick={() => setLang(v)}>{l}</button>)}
          </div>
          <div className="segmented">
            {SORTS.map(([v, l]) => <button key={v} type="button" className={sort === v ? "on" : ""} onClick={() => setSort(v)}>{l}</button>)}
          </div>
          </>
          )}
        </div>
        {err && <p className="note">{err}</p>}
        <div className="vp-grid">
          {items.map((v) => (
            <div key={v.id} className={"vp-card" + (current === v.id ? " on" : "")}>
              <div className="vp-top">
                {v.cover ? <img src={v.cover} alt="" loading="lazy" /> : <span className="vp-noimg">{(v.title || "?").slice(0, 1)}</span>}
                <div className="vp-info">
                  <strong title={v.title}>{v.title}</strong>
                  {v.author && <span>{eleven ? v.author : `oleh ${v.author}`}</span>}
                  <span>{v.uses ? `${fmt(v.uses)}× dipakai · ` : ""}{(v.languages || []).slice(0, 4).join(", ") || "-"}</span>
                </div>
              </div>
              {v.traits?.length > 0 && <div className="vp-traits">{v.traits.map((t) => <span key={t}>{t}</span>)}</div>}
              {v.desc && <p className="vp-desc">{v.desc}</p>}
              <div className="row">
                <Button variant="secondary" size="sm" disabled={!v.sample} onClick={() => player.play(v.id, v.sample)}>
                  {player.playing === v.id ? <><Square size={13} aria-hidden /> Stop</> : <><Play size={14} aria-hidden /> Contoh</>}
                </Button>
                <Button size="sm" onClick={() => onPick(v)}>{current === v.id ? <><Check size={14} aria-hidden /> Dipilih</> : "Pilih"}</Button>
              </div>
            </div>
          ))}
        </div>
        {!busy && items.length === 0 && !err && <p className="vp-empty">Tidak ada suara yang cocok. Coba kata lain atau pilih "Semua bahasa".</p>}
        <div className="vp-foot">
          {busy ? <span className="vp-empty">Mencari…</span> : more && <Button variant="secondary" onClick={() => fetchPage(page + 1, false)}>Muat lebih banyak</Button>}
          <span className="vp-credit">Suara dari {PROVIDER[provider]}. Pilih suara yang boleh dipakai untuk siaran.</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default function TtsPanel() {
  const [data, setData] = useState(null);
  const [set, setSet] = useState(null);
  const [savedKey, setSavedKey] = useState("");
  const [words, setWords] = useState("");
  const [picking, setPicking] = useState(false);
  const [heard, setHeard] = useState("");
  const [msg, setMsg] = useState({ text: "", ok: true });
  const [busy, setBusy] = useState("");
  const player = usePlayer();

  const apply = (r) => {
    setData(r);
    setSet(r.settings);
    setWords((r.settings.badWords || []).join(", "));
    setSavedKey(JSON.stringify(r.settings));
  };
  useEffect(() => {
    api("/api/streamer/tts").then(apply).catch((e) => setMsg({ text: e.message, ok: false }));
  }, []);

  if (!set) return <section className="panel"><h2><Volume2 size={18} aria-hidden /> Bacakan donasi</h2>{msg.text ? <p className="note">{msg.text}</p> : <p className="dim">Memuat…</p>}</section>;

  const patch = (p) => setSet((s) => ({ ...s, ...p }));
  const voiceOk = Boolean(set.voiceId) && (set.voiceProvider || "fish") === data.provider;
  const [speedMin, speedMax] = data.provider === "fish" ? [50, 150] : [70, 120];
  // the server accepts both spellings; show only the ones the service in use understands
  const otherSpelling = data.provider === "fish" ? ["laughs", "chuckles", "giggles", "sighs", "whispers"] : ["laughing", "chuckling", "giggling", "sighing", "whispering"];
  const donorTags = (data.safeTags || []).filter((t) => !otherSpelling.includes(t));
  const parsedWords = words.split(/[,\n]/).map((w) => w.trim().toLowerCase()).filter(Boolean);
  const dirty = JSON.stringify({ ...set, badWords: parsedWords }) !== savedKey;
  const sample = set.template.replaceAll("{nama}", SAMPLE.name).replaceAll("{nominal}", SAMPLE.amount).replaceAll("{pesan}", SAMPLE.text).replace(/\[[a-z ]+\]\s*/gi, "");
  const reset = () => {
    const old = JSON.parse(savedKey);
    setSet(old);
    setWords((old.badWords || []).join(", "));
  };

  const save = async (override) => {
    setBusy("save");
    try {
      const r = await api("/api/streamer/tts", { method: "PUT", body: { ...set, ...override, badWords: parsedWords } });
      apply(r);
      setMsg({ text: "Tersimpan. Donasi berikutnya langsung memakai pengaturan ini.", ok: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy("");
    }
  };

  const listen = async () => {
    if (!set.voiceId) {
      setMsg({ text: "Pilih suara dulu.", ok: false });
      return;
    }
    setBusy("listen");
    try {
      const r = await api("/api/streamer/tts/preview", { method: "POST", body: { ...set, enabled: false, badWords: parsedWords } });
      setHeard(r.text);
      player.play("preview", r.url, set.volume / 100);
      setMsg({ text: "", ok: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="sk">
      <Hero icon={HandCoins} title="Bacakan donasi"
        desc="Saat notifikasi donasi muncul di overlay, nama, nominal, dan pesan donatur ikut dibacakan dengan suara."
        checked={set.enabled} disabled={!data.available} onChange={(v) => patch({ enabled: v })} />

      <Checklist items={[
        { ok: data.available, warn: !data.available, text: data.available ? `Layanan suara ${PROVIDER[data.provider]} siap` : "Layanan suara belum diatur di server" },
        { ok: voiceOk, text: voiceOk ? `Suara: ${set.voiceName || "dipilih"}` : "Suara belum dipilih" },
        set.enabled && { ok: true, text: "Dibacakan di overlay bersama kartu donasi" },
      ]} />

      <Group icon={Mic} title="Suara" desc="Siapa yang membacakan, seberapa cepat, dan seberapa keras.">
        <div className="tts-voice">
          {voiceOk && set.voiceCover ? <img src={set.voiceCover} alt="" /> : <span className="vp-noimg"><Mic size={24} aria-hidden /></span>}
          <div>
            <span className="field-label">Suara dari {PROVIDER[data.provider]}</span>
            <b>{voiceOk ? set.voiceName || "Suara pilihan" : "Belum dipilih"}</b>
            {!voiceOk && set.voiceId && <em className="tts-old">Suara lama dari layanan lain, pilih lagi.</em>}
          </div>
          <Button size="sm" disabled={!data.available} onClick={() => setPicking(true)}>{voiceOk ? "Ganti suara" : "Pilih suara"}</Button>
        </div>
        <div className="sk-grid2">
          <Slider label="Kecepatan bicara" value={Math.min(speedMax, Math.max(speedMin, set.speed))} min={speedMin} max={speedMax} step={5}
            format={speedWord} help="Saran: 80–90% supaya jelas didengar penonton." onChange={(v) => patch({ speed: v })} />
          <Slider label="Volume" value={set.volume} min={0} max={100} format={(v) => `${v}%`} onChange={(v) => patch({ volume: v })} />
        </div>
        <div className="sk-actions">
          <Button variant="secondary" size="sm" onClick={player.playing === "preview" ? player.stop : listen} disabled={busy === "listen" || !data.available}>
            {busy === "listen" ? "Membuat suara…" : player.playing === "preview" ? <><Square size={13} aria-hidden /> Stop</> : <><Play size={14} aria-hidden /> Dengarkan contoh</>}
          </Button>
          <span className="sk-help">Memakai pengaturan di halaman ini, walau belum disimpan.</span>
        </div>
        {heard && <p className="tts-heard">{"\u201c"}{heard}{"\u201d"}</p>}
      </Group>

      <Group icon={MessageSquareText} title="Kalimat yang dibacakan" desc="Susunan kalimat saat ada donasi masuk.">
        <SentenceField value={set.template} max={120} chips={CHIPS} onChange={(v) => patch({ template: v })} preview={sample}
          extra={data.tags ? (EXPRESSIONS[data.provider] || EXPRESSIONS.elevenlabs) : null} extraLabel="Ekspresi"
          help={data.tags
            ? "Ekspresi seperti [excited] membuat suaranya lebih hidup; taruh sebelum kalimat yang mau diberi ekspresi. Angka dibaca dalam bahasa Indonesia (Rp50.000 jadi \u201clima puluh ribu rupiah\u201d)."
            : "Angka dibaca dalam bahasa Indonesia (Rp50.000 jadi \u201clima puluh ribu rupiah\u201d). Link di pesan dilewati."} />
        <Slider label="Panjang maksimal" value={Math.min(300, Math.max(20, set.maxChars))} min={20} max={300} step={10} format={(v) => `${v} huruf`}
          help="Pesan yang lebih panjang dipotong." onChange={(v) => patch({ maxChars: v })} />
      </Group>

      <Group icon={Coins} title="Donasi yang dibacakan" desc="Atur donasi mana saja yang diberi suara.">
        <Field label="Nominal minimum" help={set.minAmount ? `Donasi di bawah Rp${Number(set.minAmount).toLocaleString("id-ID")} tetap tampil, tapi tidak dibacakan.` : "Semua donasi dibacakan."}>
          <span className="prefixed"><span>Rp</span>
            <input inputMode="numeric" value={set.minAmount} onChange={(e) => patch({ minAmount: Number(e.target.value.replace(/\D/g, "").slice(0, 9)) || 0 })} />
          </span>
        </Field>
        <Switch label="Bacakan juga donasi media share" help="Pesannya dibacakan dulu, lalu videonya diputar." checked={set.readMedia} onChange={(v) => patch({ readMedia: v })} />
      </Group>

      <Group icon={ShieldBan} title="Saring kata kasar" desc="Kata yang disaring tidak dibacakan; tulisannya tetap tampil di kartu donasi."
        collapsible defaultOpen={false}
        summary={`${set.defaultFilter ? `Daftar bawaan aktif (${data.defaultBadWords.length} kata)` : "Daftar bawaan mati"} · ${parsedWords.length} kata tambahan`}>
        <Switch label="Pakai daftar bawaan" help={`${data.defaultBadWords.length} kata kasar umum dalam bahasa Indonesia.`} checked={set.defaultFilter} onChange={(v) => patch({ defaultFilter: v })} />
        <details className="tts-words">
          <summary>Lihat daftar bawaan</summary>
          <p>{data.defaultBadWords.join(", ")}</p>
        </details>
        <Field label="Kata tambahan" help="Pisahkan dengan koma. Berlaku juga untuk Bacakan komentar.">
          <textarea rows={3} value={words} placeholder="contoh: nama_mantan, spam, kata_lain" onChange={(e) => setWords(e.target.value)} />
        </Field>
      </Group>

      {data.tags && (
        <Group icon={Smile} title="Ekspresi dari penonton" desc="Penonton boleh menulis ekspresi di pesan donasi."
          collapsible defaultOpen={false} summary={set.allowTags ? "Diizinkan" : "Tidak diizinkan"}>
          <Switch label="Izinkan ekspresi di pesan donasi" help={`Contoh pesan: \u201c${data.provider === "fish" ? "[laughing]" : "[laughs]"} mantap bang\u201d.`} checked={set.allowTags} onChange={(v) => patch({ allowTags: v })} />
          {set.allowTags && <Note>Hanya ekspresi aman yang dipakai (maks 3 per pesan): {donorTags.map((t) => `[${t}]`).join(" ")}. Ekspresi lain seperti [screaming] dibuang.</Note>}
        </Group>
      )}

      {!data.available && <Note tone="bad">Suara belum bisa dipakai: kunci layanan suara belum diisi di server.</Note>}

      <SaveBar dirty={dirty} busy={busy === "save"} onSave={() => save()} onReset={reset} msg={msg} />

      {picking && (
        <VoicePicker
          provider={data.provider}
          current={voiceOk ? set.voiceId : ""}
          onClose={() => setPicking(false)}
          onPick={(v) => {
            patch({ voiceId: v.id, voiceName: v.title.slice(0, 60), voiceCover: v.cover || "", voiceOwner: v.owner || "", voiceProvider: v.provider || data.provider });
            setPicking(false);
            setMsg({ text: `Suara \u201c${v.title}\u201d dipilih. Jangan lupa simpan.`, ok: true });
          }}
        />
      )}
    </div>
  );
}
