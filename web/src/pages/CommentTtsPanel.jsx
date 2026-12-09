import { useEffect, useState } from "react";
import { AudioLines, Filter, Gauge, Headphones, MessageCircle, MessageSquareText, Mic, Play, Sparkles } from "lucide-react";
import { api } from "../api.js";
import { onVoices, pickVoice } from "../overlay/commentSpeaker.js";
import { Checklist, Choice, Field, Group, Hero, Note, SaveBar, SentenceField, Slider, Switch, duration, speedWord } from "../components/SettingsKit.jsx";
import { Button } from "../components/Button.jsx";
import { VoicePicker } from "./TtsPanel.jsx";

const CHIPS = [["{nama}", "nama penonton"], ["{pesan}", "isi komentar"]];
const SAMPLE = { name: "budi gaming", text: "Halo bang, semangat live hari ini!" };

// languages offered even when this browser has no voice for them (OBS may have one)
const LANGS = [
  ["id-ID", "Indonesia"], ["jv-ID", "Jawa"], ["su-ID", "Sunda"], ["ms-MY", "Melayu"],
  ["en-US", "Inggris (AS)"], ["en-GB", "Inggris (UK)"], ["ar-SA", "Arab"], ["ja-JP", "Jepang"],
  ["ko-KR", "Korea"], ["zh-CN", "Mandarin"], ["th-TH", "Thai"], ["vi-VN", "Vietnam"],
  ["tl-PH", "Filipina"], ["hi-IN", "Hindi"], ["es-ES", "Spanyol"], ["pt-BR", "Portugis (Brasil)"],
  ["fr-FR", "Prancis"], ["de-DE", "Jerman"], ["ru-RU", "Rusia"], ["tr-TR", "Turki"],
];
const langName = (code) => {
  const hit = LANGS.find(([c]) => c.toLowerCase() === code.toLowerCase());
  if (hit) return hit[1];
  try {
    return new Intl.DisplayNames(["id"], { type: "language" }).of(code) || code;
  } catch {
    return code;
  }
};
// ElevenLabs: the language it is made to read in (ISO 639 codes)
const ELEVEN_LANGS = [
  ["id", "Indonesia"], ["jv", "Jawa"], ["su", "Sunda"], ["ban", "Bali"], ["bew", "Betawi"], ["ace", "Aceh"],
  ["ms", "Melayu"], ["en", "Inggris"], ["ar", "Arab"], ["ja", "Jepang"], ["ko", "Korea"], ["zh", "Mandarin"],
  ["th", "Thai"], ["vi", "Vietnam"], ["fil", "Filipina"], ["hi", "Hindi"], ["es", "Spanyol"], ["pt", "Portugis"],
  ["fr", "Prancis"], ["de", "Jerman"], ["ru", "Rusia"], ["tr", "Turki"],
];
const baseOf = (code) => String(code).toLowerCase().split(/[-_]/)[0];

// Speaks a sample right here with the browser voice, the way the overlay (or panel) will.
function speakHere(text, set) {
  const synth = window.speechSynthesis;
  if (!synth) return false;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = set.lang || "id-ID";
  const v = pickVoice(u.lang, set.voice);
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
  const [voices, setVoices] = useState([]);
  const [picking, setPicking] = useState(false);
  useEffect(() => onVoices((vs) => setVoices(vs.map((v) => ({ name: v.name, lang: v.lang.replace("_", "-"), local: v.localService })))), []);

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

  if (!set) return <section className="panel"><h2><MessageCircle size={18} aria-hidden /> Bacakan komentar</h2>{msg.text ? <p className="note">{msg.text}</p> : <p className="dim">Memuat…</p>}</section>;

  const patch = (p) => setSet((s) => ({ ...s, ...p }));
  const dirty = JSON.stringify(set) !== savedKey;
  const eleven = set.engine === "elevenlabs";
  // its own ElevenLabs voice, or (none picked) the one of the donation TTS
  const ownVoice = Boolean(set.voiceId) && (set.voiceProvider || "fish") === data.provider;
  const lang = set.lang || "id-ID";
  const langs = [...LANGS.map(([c]) => c)];
  for (const v of voices) if (!langs.some((c) => c.toLowerCase() === v.lang.toLowerCase())) langs.push(v.lang);
  if (!langs.some((c) => c.toLowerCase() === lang.toLowerCase())) langs.push(lang);
  const langVoices = voices.filter((v) => baseOf(v.lang) === baseOf(lang));
  const voiceMissing = set.voice && voices.length > 0 && !voices.some((v) => v.name === set.voice);
  const sample = set.template.replaceAll("{nama}", SAMPLE.name).replaceAll("{pesan}", SAMPLE.text);

  const save = async () => {
    setBusy("save");
    try {
      apply(await api("/api/streamer/tts/comments", { method: "PUT", body: set }));
      setMsg({ text: "Tersimpan. Komentar berikutnya langsung memakai pengaturan ini.", ok: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy("");
    }
  };

  const test = async () => {
    setBusy("test");
    try {
      // the panel tab reads only with the saved settings: save first so the test is heard
      if (dirty) apply(await api("/api/streamer/tts/comments", { method: "PUT", body: set }));
      const r = await api("/api/streamer/tts/comments/test", { method: "POST", body: { settings: set } });
      const where = "Dibacakan di tab panel yang memutar musik.";
      const free = eleven && r.engine === "browser" ? " (Pakai suara gratis karena suara ElevenLabs belum dipilih.)" : "";
      setMsg({ text: `${where}${free}`, ok: true });
    } catch (e) {
      setMsg({ text: e.message, ok: false });
    } finally {
      setBusy("");
    }
  };

  const listenHere = () => {
    if (!speakHere(sample, set)) setMsg({ text: "Browser ini tidak punya suara bawaan.", ok: false });
  };

  return (
    <div className="sk">
      <Hero icon={MessageCircle} title="Bacakan komentar live"
        desc="Komentar penonton di TikTok LIVE dibacakan satu per satu dari panel ini, jadi kamu tidak perlu terus membaca chat."
        checked={set.enabled} onChange={(v) => patch({ enabled: v })} />

      <Checklist items={[
        { ok: data.liveReady, text: data.liveReady ? "Pembaca live TikTok siap" : "Pembaca live TikTok belum siap di server", warn: !data.liveReady },
        set.enabled && { ok: true, text: "Dibacakan dari tab panel ini" },
        set.enabled && eleven && { ok: data.elevenReady, text: data.elevenReady ? `Suara ElevenLabs: ${data.voiceName || "dipilih"}` : "Suara ElevenLabs belum dipilih, sementara pakai suara gratis" },
      ]} />

      <Note>Komentar dibacakan oleh tab panel, sama seperti musik. Biarkan tab panel tetap terbuka selama live, klik sekali di halamannya supaya browser mengizinkan suara, dan pastikan audio desktop ikut masuk ke live. Mau teks komentarnya tampil di layar live? Tambahkan widget {"“"}Teks komentar{"”"} di overlay.</Note>

      <Group icon={AudioLines} title="Suara" desc="Jenis suara, bahasa, kecepatan, dan keras-pelannya.">
        <Choice label="Jenis suara" value={set.engine} onChange={(v) => patch({ engine: v })} options={[
          { value: "browser", icon: AudioLines, label: "Gratis", desc: "Suara bawaan browser. Agak robotik, tapi tanpa biaya." },
          { value: "elevenlabs", icon: Sparkles, label: "ElevenLabs", desc: "Suara seperti manusia. Memakai kredit untuk setiap komentar." },
        ]} />
        {eleven && (
          <div className="sk-grid2">
            <Field label="Model suara">
              <div className="tts-voice sm">
                {ownVoice && set.voiceCover ? <img src={set.voiceCover} alt="" /> : <span className="vp-noimg"><Mic size={20} aria-hidden /></span>}
                <div>
                  <span className="field-label">{ownVoice ? "Suara khusus komentar" : "Sama dengan Bacakan donasi"}</span>
                  <b>{ownVoice ? set.voiceName || "Suara pilihan" : data.donationVoice || "Belum dipilih"}</b>
                  {!ownVoice && !data.donationVoice && <em className="tts-old">Pilih suara dulu. Sampai itu, dipakai suara gratis.</em>}
                </div>
                <div className="tts-voice-act">
                  {ownVoice && <Button variant="ghost" size="sm" onClick={() => patch({ voiceId: "", voiceName: "", voiceCover: "", voiceOwner: "", voiceProvider: "" })}>Pakai suara donasi</Button>}
                  <Button size="sm" onClick={() => setPicking(true)}>{ownVoice ? "Ganti" : "Pilih suara"}</Button>
                </div>
              </div>
            </Field>
            <Field label="Bahasa" help={set.elevenLang
              ? "Semua komentar dibaca dengan lafal bahasa ini. Tidak diterjemahkan."
              : "ElevenLabs menebak bahasa dari tulisan tiap komentar."}>
              <select value={set.elevenLang || ""} onChange={(e) => patch({ elevenLang: e.target.value })}>
                <option value="">Otomatis (ikut tulisan komentar)</option>
                {ELEVEN_LANGS.map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}
              </select>
            </Field>
          </div>
        )}
        <div className="sk-grid2">
          {!eleven && (
            <Field label="Bahasa">
              <select value={lang} onChange={(e) => patch({ lang: e.target.value, voice: "" })}>
                {langs.map((c) => <option key={c} value={c}>{langName(c)} ({c})</option>)}
              </select>
            </Field>
          )}
          {!eleven && (
            <Field label="Pilihan suara" help={langVoices.length === 0 && voices.length > 0
              ? `Browser ini tidak punya suara ${langName(lang)}.`
              : "Suara bertanda “online” biasanya paling natural."}>
              <select value={set.voice || ""} onChange={(e) => patch({ voice: e.target.value })}>
                <option value="">Otomatis (paling natural)</option>
                {langVoices.map((v) => <option key={v.name} value={v.name}>{v.name.replace(/^Microsoft |^Google /, "")}{v.local ? "" : " · online"}</option>)}
                {voiceMissing && <option value={set.voice}>{set.voice} (tidak ada di browser ini)</option>}
              </select>
            </Field>
          )}
          <Slider label="Kecepatan bicara" value={eleven ? Math.min(120, Math.max(70, set.speed)) : set.speed}
            min={eleven ? 70 : 50} max={eleven ? 120 : 150} step={5} format={speedWord} onChange={(v) => patch({ speed: v })} />
          <Slider label="Volume" value={set.volume} min={0} max={100} format={(v) => `${v}%`} onChange={(v) => patch({ volume: v })} />
        </div>
        {!eleven && (
          <div className="sk-actions">
            <Button variant="secondary" size="sm" onClick={listenHere}><Play size={15} aria-hidden /> Dengarkan contoh</Button>
          </div>
        )}
      </Group>

      <Group icon={MessageSquareText} title="Kalimat yang dibacakan" desc="Atur susunan kalimatnya, misal sebut nama penonton dulu.">
        <SentenceField value={set.template} max={80} chips={CHIPS} onChange={(v) => patch({ template: v })} preview={sample}
          help={`Harus memuat isi komentar. Emoji, link, dan kata kasar dilewati otomatis.${baseOf(lang) === "id" ? " Angka dibaca dalam bahasa Indonesia." : ""}`} />
        <Slider label="Panjang maksimal" value={set.maxChars} min={20} max={200} step={10} format={(v) => `${v} huruf`}
          help="Komentar yang lebih panjang dipotong supaya tidak kelamaan." onChange={(v) => patch({ maxChars: v })} />
      </Group>

      <Group icon={Gauge} title="Seberapa sering dibacakan" desc="Supaya chat ramai tidak bikin suaranya nonstop."
        collapsible summary={`Jeda ${set.gap ? duration(set.gap) : "tidak ada"} · penonton sama ${set.perUser ? duration(set.perUser) : "kapan saja"}`}>
        <Slider label="Jeda antar komentar" value={set.gap} min={0} max={60} format={(v) => (v ? duration(v) : "Tanpa jeda")} onChange={(v) => patch({ gap: v })}
          help={set.gap === 0
            ? "Komentar dibacakan bergantian tanpa berhenti. Kalau chat ramai, hanya 3 komentar terbaru yang ditunggu."
            : "Komentar yang masuk selama jeda ditunggu (3 terbaru, paling lama 25 detik), sisanya dilewati."} />
        <Slider label="Penonton yang sama dibaca lagi setelah" value={set.perUser} min={0} max={600} step={10}
          format={(v) => (v ? duration(v) : "Kapan saja")} onChange={(v) => patch({ perUser: v })}
          help="Mencegah satu penonton menguasai suara dengan spam komentar." />
        {eleven && (
          <Slider label="Batas ElevenLabs per jam" value={set.hourCap} min={0} max={500} step={10} format={(v) => `${v} komentar`}
            onChange={(v) => patch({ hourCap: v })} help="Lewat batas ini, sisa jam itu pakai suara gratis supaya kredit tidak cepat habis." />
        )}
      </Group>

      <Group icon={Filter} title="Komentar yang dilewati" desc="Komentar yang tidak perlu dibacakan."
        collapsible defaultOpen={false}
        summary={[set.skipCmd && "perintah", set.skipHost && "komentarmu", `di bawah ${set.minChars} huruf`].filter(Boolean).join(" · ")}>
        <Switch label="Lewati perintah" help="Komentar yang diawali ! atau /, misal !play untuk request lagu." checked={set.skipCmd} onChange={(v) => patch({ skipCmd: v })} />
        <Switch label="Lewati komentarku sendiri" help="Komentar dari akun TikTok kamu tidak dibacakan." checked={set.skipHost} onChange={(v) => patch({ skipHost: v })} />
        <Slider label="Lewati komentar yang terlalu pendek" value={set.minChars} min={1} max={10} format={(v) => `di bawah ${v} huruf`}
          help={`Komentar seperti “p” atau “wk” tidak dibacakan.`} onChange={(v) => patch({ minChars: v })} />
        <Note>Kata kasar diambil dari daftar di bagian Bacakan donasi.</Note>
      </Group>

      <SaveBar dirty={dirty} busy={busy === "save"} onSave={save} onReset={() => setSet(JSON.parse(savedKey))} msg={msg}>
        <Button variant="secondary" size="sm" onClick={test} disabled={busy === "test"}>
          <Headphones size={15} aria-hidden /> {busy === "test" ? "Mengirim…" : "Tes suara"}
        </Button>
      </SaveBar>

      {picking && (
        <VoicePicker
          provider={data.provider}
          current={ownVoice ? set.voiceId : ""}
          onClose={() => setPicking(false)}
          onPick={(v) => {
            patch({ voiceId: v.id, voiceName: v.title.slice(0, 60), voiceCover: v.cover || "", voiceOwner: v.owner || "", voiceProvider: v.provider || data.provider });
            setPicking(false);
            setMsg({ text: `Suara “${v.title}” dipilih untuk komentar. Jangan lupa simpan.`, ok: true });
          }}
        />
      )}
    </div>
  );
}
