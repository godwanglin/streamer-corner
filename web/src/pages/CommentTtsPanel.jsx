import { useEffect, useRef, useState } from "react";
import { Headphones, MessageCircle, Play } from "lucide-react";
import { api } from "../api.js";

const CHIPS = [["{nama}", "nama"], ["{pesan}", "pesan"]];

function Range({ label, value, min, max, step = 1, suffix, onChange }) {
  return (
    <label className="tts-range">
      <span>{label} <b>{value}{suffix}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

// Speaks a sample right here with the browser voice, the way the overlay will.
function speakHere(text, set) {
  const synth = window.speechSynthesis;
  if (!synth) return false;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "id-ID";
  const id = synth.getVoices().filter((v) => /^id([-_]|$)/i.test(v.lang));
  const v = id.find((x) => /natural|online|google/i.test(x.name)) || id[0];
  if (v) u.voice = v;
  u.rate = set.speed / 100;
  u.volume = set.volume / 100;
  synth.speak(u);
  return true;
}

export default function CommentTtsPanel() {
  const [data, setData] = useState(null);
  const [set, setSet] = useState(null);
  const [savedKey, setSavedKey] = useState("");
  const [msg, setMsg] = useState({ text: "", ok: true });
  const [busy, setBusy] = useState("");
  const tplRef = useRef(null);

  const apply = (r) => {
    setData(r);
    setSet(r.settings);
    setSavedKey(JSON.stringify(r.settings));
  };
  useEffect(() => {
    api("/api/streamer/tts/comments").then(apply).catch((e) => setMsg({ text: e.message, ok: false }));
    window.speechSynthesis?.getVoices();
    return () => window.speechSynthesis?.cancel();
  }, []);

  if (!set) return <section className="panel"><h2><MessageCircle size={18} aria-hidden /> TTS komentar</h2>{msg.text ? <p className="note">{msg.text}</p> : <p className="dim">Memuat…</p>}</section>;

  const patch = (p) => setSet((s) => ({ ...s, ...p }));
  const dirty = JSON.stringify(set) !== savedKey;
  const eleven = set.engine === "elevenlabs";

  const insert = (token) => {
    const el = tplRef.current;
    const v = set.template;
    const at = el?.selectionStart ?? v.length;
    const end = el?.selectionEnd ?? at;
    patch({ template: (v.slice(0, at) + token + v.slice(end)).slice(0, 80) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };

  const save = async () => {
    setBusy("save");
    try {
      apply(await api("/api/streamer/tts/comments", { method: "PUT", body: set }));
      setMsg({ text: "Tersimpan. Komentar berikutnya memakai pengaturan ini.", ok: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy("");
    }
  };

  const test = async () => {
    setBusy("test");
    try {
      const r = await api("/api/streamer/tts/comments/test", { method: "POST", body: { settings: set } });
      const where = r.listening
        ? "Dikirim ke overlay yang punya widget Suara komentar."
        : "Belum ada overlay terbuka yang punya widget Suara komentar, jadi belum terdengar di sana. Tambahkan widgetnya lalu buka overlay (atau Preview).";
      const free = eleven && r.engine === "browser" ? " Suara gratis dipakai karena belum ada suara ElevenLabs di TTS donasi." : "";
      setMsg({ text: `“${r.text}” ${where}${free}`, ok: r.listening });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy("");
    }
  };

  const listenHere = () => {
    const sample = set.template.replaceAll("{nama}", "budi gaming").replaceAll("{pesan}", "Halo bang, semangat seratus persen live hari ini!");
    if (!speakHere(sample, set)) setMsg({ text: "Browser ini tidak punya suara bawaan.", ok: false });
  };

  return (
    <section className="panel">
      <h2><MessageCircle size={18} aria-hidden /> TTS komentar</h2>
      {!data.liveReady && <p className="note">Pembaca live TikTok belum siap di server, jadi komentar belum bisa dibaca.</p>}
      <div className="tts-grid">
        <div className="tts-col">
          <label className="tts-switch">
            <input type="checkbox" checked={set.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
            <span>
              <b>Bacakan komentar live</b>
              <em>Dibacakan paling banyak satu komentar per jeda. Komentar yang masuk saat jeda ditunggu (3 terbaru, maksimal 25 detik), jadi chat sepi tetap terbaca dan chat ramai tidak menumpuk. Butuh widget “Suara komentar” di overlay.</em>
            </span>
          </label>

          <div className="field">
            <span className="field-label">Suara</span>
            <div className="segmented">
              <button type="button" className={!eleven ? "on" : ""} onClick={() => patch({ engine: "browser" })}>Gratis (suara browser)</button>
              <button type="button" className={eleven ? "on" : ""} onClick={() => patch({ engine: "elevenlabs" })}>ElevenLabs</button>
            </div>
            {eleven ? (
              <p className="dim tts-hint">
                {data.elevenReady
                  ? <>Memakai suara TTS donasi: <b>{data.voiceName || "suara pilihan"}</b>. Memakai kredit ElevenLabs untuk setiap komentar yang dibacakan.</>
                  : <>Belum ada suara ElevenLabs di panel TTS donasi, jadi sementara memakai suara gratis.</>}
              </p>
            ) : (
              <p className="dim tts-hint">Gratis, tapi lebih robotik. Suaranya diputar oleh browser di overlay: di OBS dan TikTok LIVE Studio suara ini keluar lewat speaker komputer, jadi pastikan audio desktop ikut direkam.</p>
            )}
          </div>

          <div className="tts-tpl">
            <label>
              Yang dibacakan
              <input ref={tplRef} value={set.template} maxLength={80} onChange={(e) => patch({ template: e.target.value })} />
            </label>
            <div className="ds-chips">
              <span>Sisipkan:</span>
              {CHIPS.map(([t, l]) => <button key={t} type="button" className="ds-chip" onClick={() => insert(t)}>{l}</button>)}
            </div>
            <p className="dim tts-hint">Emoji, link, dan kata kasar (daftar dari TTS donasi) dilewati. Angka dibaca dalam bahasa Indonesia.</p>
          </div>

          <Range label="Jeda antar komentar" value={set.gap} min={0} max={60} suffix=" detik" onChange={(v) => patch({ gap: v })} />
            {set.gap === 0 && <p className="dim tts-hint">Tanpa jeda: komentar dibacakan bergantian begitu yang sebelumnya selesai. Saat chat ramai hanya 3 komentar terbaru yang ditunggu, sisanya dilewati.{set.engine === "elevenlabs" ? " Kuota ElevenLabs per jam lebih cepat habis." : ""}</p>}
          <Range label="Penonton yang sama dibaca lagi setelah" value={set.perUser} min={0} max={600} step={10} suffix=" detik" onChange={(v) => patch({ perUser: v })} />
        </div>

        <div className="tts-col">
          <Range label="Panjang maksimal" value={set.maxChars} min={20} max={200} step={10} suffix=" huruf" onChange={(v) => patch({ maxChars: v })} />
          <Range label="Lewati komentar lebih pendek dari" value={set.minChars} min={1} max={10} suffix=" huruf" onChange={(v) => patch({ minChars: v })} />
          <Range label="Volume" value={set.volume} min={0} max={100} suffix="%" onChange={(v) => patch({ volume: v })} />
          <Range label="Kecepatan bicara" value={eleven ? Math.min(120, Math.max(70, set.speed)) : set.speed} min={eleven ? 70 : 50} max={eleven ? 120 : 150} step={5} suffix="%" onChange={(v) => patch({ speed: v })} />
          {eleven && (
            <Range label="Batas ElevenLabs per jam" value={set.hourCap} min={0} max={500} step={10} suffix=" komentar" onChange={(v) => patch({ hourCap: v })} />
          )}
          {eleven && <p className="dim tts-hint">Lewat batas ini, sisa jam itu memakai suara gratis supaya kredit tidak jebol.</p>}
          <label className="toggle">
            <input type="checkbox" checked={set.skipCmd} onChange={(e) => patch({ skipCmd: e.target.checked })} />
            <span>Lewati komentar yang diawali ! atau /</span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={set.skipHost} onChange={(e) => patch({ skipHost: e.target.checked })} />
            <span>Jangan bacakan komentarku sendiri</span>
          </label>

          <div className="tts-box">
            <b><Headphones size={16} aria-hidden /> Coba</b>
            <p className="dim tts-hint">Donasi selalu didahulukan: saat donasi dibacakan, komentar menunggu.</p>
            <div className="row">
              {!eleven && <button type="button" className="ghost" onClick={listenHere}><Play size={15} aria-hidden /> Dengarkan di sini</button>}
              <button type="button" onClick={test} disabled={busy === "test"}>{busy === "test" ? "Mengirim…" : "Tes di overlay"}</button>
            </div>
          </div>
        </div>
      </div>

      <div className="row tts-save">
        <button onClick={save} disabled={busy === "save" || !dirty}>{busy === "save" ? "Menyimpan…" : dirty ? "Simpan" : "Tersimpan"}</button>
        {msg.text && <span className={msg.ok ? "ok-text" : "note"}>{msg.text}</span>}
      </div>
    </section>
  );
}
