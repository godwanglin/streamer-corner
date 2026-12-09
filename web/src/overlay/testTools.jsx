import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { api } from "../api.js";
import { loadGiftCatalog } from "./widgets.jsx";
import { Button } from "../components/Button.jsx";

// Sample gifts and donations for one overlay, shared by the editor and the browser preview.
// They go through the same live channel as real ones but never reach the game.

const TEST_GIFTS = ["Rose", "Finger Heart", "GG", "TikTok", "Corgi", "Galaxy", "Money Gun", "Whale Diving", "Lion", "TikTok Universe"];
const TEST_SENDERS = ["penonton_setia", "budi.gaming", "sultan_live", "ayu_cantik", "rizky99", "mamang_racing"];
const TEST_MESSAGES = ["Semangat streamingnya!", "Gas terus bang!", "Salam dari Bandung 👋", "Mantap, lanjutkan!", ""];
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// Big Buck Bunny on the Blender Foundation channel: open licence and long-lived.
export const SAMPLE_MEDIA = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
const MEDIA_KEY = "bv:test-media";
const readMedia = () => {
  try {
    return localStorage.getItem(MEDIA_KEY) || SAMPLE_MEDIA;
  } catch {
    return SAMPLE_MEDIA;
  }
};

export async function sendTestGift(overlayId) {
  const cat = await loadGiftCatalog();
  const g = cat.byName.get(pick(TEST_GIFTS).toLowerCase()) || cat.list[0];
  await api(`/api/streamer/overlays/${overlayId}/test`, {
    method: "POST",
    body: { giftId: g?.id ?? 0, gift: g?.name ?? "Rose", coins: g?.coins ?? 1, amount: pick([1, 1, 1, 3, 5, 10]), sender: pick(TEST_SENDERS) },
  });
}

// Why a sample donation was not read aloud, from the server's answer.
const TTS_REASON = {
  unavailable: "TTS belum aktif di server.",
  off: "TTS sedang mati. Nyalakan di menu Suara (TTS) → Bacakan donasi.",
  voice: "Belum ada suara untuk layanan TTS yang dipakai. Pilih suara di menu Suara (TTS) → Bacakan donasi, lalu Simpan.",
  media: "Donasi media share tidak dibacakan. Nyalakan opsinya di menu Suara (TTS) → Bacakan donasi.",
};
export const ttsNote = (reason) => (reason ? `Tanpa suara: ${TTS_REASON[reason] || reason}` : "");

// A media share plays for amount / mediaRate seconds, so the sample pays for 15 s on the
// overlay's first Donasi widget. Returns whether the overlay has a Donasi widget and, when the
// donation is not read aloud, why.
export async function sendTestDonation(overlayId, items, media = "") {
  const donate = (items || []).find((i) => i.type === "donate");
  const rate = Number(donate?.props?.mediaRate) || 200;
  const r = await api("/api/streamer/donation-styles/test", {
    method: "POST",
    body: {
      overlay: Number(overlayId), name: pick(TEST_SENDERS), message: pick(TEST_MESSAGES), media,
      amount: media ? rate * 15 : pick([5000, 10000, 20000, 50000, 100000]),
    },
  });
  return { hasWidget: Boolean(donate), tts: r?.tts || "" };
}

// "Tes media share": which YouTube link to play, prefilled with the last one used.
export function MediaTestDialog({ onSend, onClose }) {
  const [link, setLink] = useState(readMedia);
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const send = (e) => {
    e.preventDefault();
    const url = link.trim() || SAMPLE_MEDIA;
    try {
      localStorage.setItem(MEDIA_KEY, url);
    } catch {
      /* private window: just don't remember it */
    }
    onSend(url);
  };
  return createPortal(
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="mt-title" onSubmit={send}>
        <header className="modal-head">
          <h2 id="mt-title">Tes media share</h2>
          <button type="button" className="icon-plain" onClick={onClose} aria-label="Tutup"><X size={18} /></button>
        </header>
        <label className="mt-field">
          Link YouTube
          <input autoFocus value={link} placeholder={SAMPLE_MEDIA} onChange={(e) => setLink(e.target.value)} />
        </label>
        <p className="mt-note">Donasi contoh dengan video ini muncul di overlay ini selama 15 detik. Biarkan link bawaan kalau hanya ingin melihat tampilannya.</p>
        <div className="row">
          <Button type="submit">Kirim</Button>
          <Button variant="secondary" onClick={() => setLink(SAMPLE_MEDIA)}>Pakai video contoh</Button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
