import { useEffect, useState } from "react";
import { Clapperboard, Eye, EyeOff, Gift, HandCoins } from "lucide-react";
import { MediaTestDialog, sendTestDonation, sendTestGift, ttsNote } from "./testTools.jsx";

const BGS = [["check", "Kotak"], ["dark", "Gelap"], ["light", "Terang"], ["none", "Transparan"]];

// Only loaded with ?preview=true, so the browser source in OBS never pays for it.
// Browsers block video with sound until the page has been clicked once; the start screen
// is that click, so a test media share plays straight away with its audio.
export default function PreviewTools({ overlay, bg, setBg }) {
  const [started, setStarted] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [mediaTest, setMediaTest] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    if (!msg) return undefined;
    const t = setTimeout(() => setMsg(""), 7000);
    return () => clearTimeout(t);
  }, [msg]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key.toLowerCase() === "h" && !/INPUT|TEXTAREA/.test(e.target.tagName)) setHidden((h) => !h);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const run = async (fn, okText) => {
    try {
      const result = await fn();
      if (result && result.hasWidget === false) setMsg("Terkirim, tapi overlay ini belum punya widget Donasi.");
      else setMsg(result?.tts ? `${okText} ${ttsNote(result.tts)}` : okText);
    } catch (e) {
      setMsg(e.status === 401 ? "Login dulu di panel (di browser yang sama) supaya tombol tes bisa dipakai." : e.message);
    }
  };

  const start = () => {
    // a short silent sound inside the click makes sure audio is unlocked for this page
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        const ctx = new Ctx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0;
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.05);
        osc.onended = () => ctx.close();
      }
    } catch {
      /* no Web Audio: the click alone still counts */
    }
    setStarted(true);
  };

  if (!started) {
    return (
      <div className="pv-gate" onClick={start}>
        <div className="pv-gate-card" role="dialog" aria-labelledby="pv-title">
          <div className="pv-gate-icon" aria-hidden>▶</div>
          <h2 id="pv-title">Pratinjau overlay “{overlay.name}”</h2>
          <p>Klik sekali supaya browser mengizinkan suara. Setelah itu video media share langsung berputar otomatis saat dites.</p>
          <button type="button" autoFocus onClick={(e) => { e.stopPropagation(); start(); }}>Mulai pratinjau</button>
          <em>Ini halaman pratinjau. Untuk OBS atau TikTok LIVE Studio, pakai link overlay tanpa ?preview.</em>
        </div>
      </div>
    );
  }

  return (
    <>
      {hidden ? (
        <button type="button" className="pv-show" onClick={() => setHidden(false)} title="Tampilkan tombol tes (H)"><Eye size={16} /></button>
      ) : (
        <div className="pv-bar">
          <b className="pv-name">{overlay.name}</b>
          <button type="button" onClick={() => run(() => sendTestGift(overlay.id), "Gift contoh terkirim.")}><Gift size={16} /> Tes gift</button>
          <button type="button" onClick={() => run(() => sendTestDonation(overlay.id, overlay.items), "Donasi contoh terkirim.")}><HandCoins size={16} /> Tes donasi</button>
          <button type="button" onClick={() => setMediaTest(true)}><Clapperboard size={16} /> Tes media share</button>
          <span className="pv-sep" />
          <div className="segmented pv-bg">
            {BGS.map(([v, l]) => (
              <button key={v} type="button" className={bg === v ? "on" : ""} onClick={() => setBg(v)}>{l}</button>
            ))}
          </div>
          <button type="button" className="pv-hide" onClick={() => setHidden(true)} title="Sembunyikan (H)"><EyeOff size={16} /></button>
          {msg && <span className="pv-msg">{msg}</span>}
        </div>
      )}
      {mediaTest && (
        <MediaTestDialog
          onClose={() => setMediaTest(false)}
          onSend={(url) => {
            setMediaTest(false);
            run(() => sendTestDonation(overlay.id, overlay.items, url), "Donasi media share terkirim.");
          }}
        />
      )}
    </>
  );
}
