import { useSearchParams } from "react-router-dom";
import { HandCoins, MessageCircle } from "lucide-react";
import TtsPanel from "./TtsPanel.jsx";
import CommentTtsPanel from "./CommentTtsPanel.jsx";
import MusicPanel from "./MusicPanel.jsx";

// Sidebar pages: "Suara (TTS)" (donations and live comments read aloud) and "Musik" (song requests).

const TTS_TABS = [
  { id: "donasi", label: "Bacakan donasi", icon: HandCoins },
  { id: "komentar", label: "Bacakan komentar", icon: MessageCircle },
];

export function TtsPage() {
  // the part lives in the URL (?bagian=komentar), so a link or a reload opens the same one
  const [params, setParams] = useSearchParams();
  const sub = params.get("bagian") === "komentar" ? "komentar" : "donasi";
  return (
    <>
      <header>
        <h1>Suara (TTS)</h1>
        <p>Donasi dan komentar penonton dibacakan dengan suara, jadi kamu bisa tetap fokus bermain.</p>
      </header>
      <div className="page-tabs" role="tablist" aria-label="Jenis suara">
        {TTS_TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={sub === t.id} className={sub === t.id ? "on" : ""}
            onClick={() => setParams(t.id === "donasi" ? {} : { bagian: t.id }, { replace: true })}>
            <t.icon size={17} aria-hidden />{t.label}
          </button>
        ))}
      </div>
      <div className="tab-body" key={sub} role="tabpanel">
        {sub === "donasi" ? <TtsPanel /> : <CommentTtsPanel />}
      </div>
    </>
  );
}

export function MusicPage() {
  return (
    <>
      <header>
        <h1>Musik</h1>
        <p>Penonton minta lagu lewat komentar, lagunya diputar di mini player panel ini.</p>
      </header>
      <div className="tab-body">
        <MusicPanel />
      </div>
    </>
  );
}
