// Reads live comments aloud: an MP3 made by ElevenLabs, or the browser's own speech (free).
// Used by the overlay's "Suara komentar" widget and, when the streamer picks "Panel", by the
// panel tab that plays the music. At most three wait; anything older than 30 s is dropped so
// the reading never lags the chat.

export const synth = typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;

// The voice for a language: the one picked by name when this browser has it, else the most
// natural-sounding one of that language, else any voice of the same base language.
export function pickVoice(lang = "id-ID", name = "") {
  const vs = synth?.getVoices() || [];
  if (name) {
    const v = vs.find((x) => x.name === name);
    if (v) return v;
  }
  const want = String(lang || "id-ID").toLowerCase().replace("_", "-");
  const base = want.split("-")[0];
  const same = vs.filter((v) => v.lang.toLowerCase().replace("_", "-") === want);
  const near = same.length ? same : vs.filter((v) => v.lang.toLowerCase().split(/[-_]/)[0] === base);
  return near.find((v) => /natural|online|google/i.test(v.name)) || near[0] || null;
}

// Voices load late in some browsers: calls back once the list is there (and on later changes).
export function onVoices(fn) {
  if (!synth) return () => {};
  fn(synth.getVoices());
  const on = () => fn(synth.getVoices());
  synth.addEventListener?.("voiceschanged", on);
  return () => synth.removeEventListener?.("voiceschanged", on);
}

// createCommentSpeaker({ isBusy, onShow, onHide, caption, captionSec })
//   push(comment)  queue one ({ speak, tts, engine, volume, rate, lang, voice, mute, ... })
//   gate(busy)     a donation started (cuts the comment short) or ended (carries on)
//   destroy()
export function createCommentSpeaker({ isBusy = () => false, onShow, onHide, caption = true, captionSec = 6 }) {
  const queue = [];
  let playing = null; // { token, stop }
  let hide = null;
  let alive = true;
  synth?.getVoices(); // starts loading the voice list

  const stop = () => {
    if (playing) playing.stop();
    playing = null;
  };
  const next = () => {
    if (!alive || playing || isBusy()) return;
    let c = queue.shift();
    while (c && Date.now() - c.got > 30000) c = queue.shift();
    if (!c) return;
    const token = {};
    let safety = null;
    const done = () => {
      if (!playing || playing.token !== token) return;
      clearTimeout(safety);
      playing = null;
      setTimeout(next, 400);
    };
    if (caption && onShow) {
      clearTimeout(hide);
      onShow({ ...c, key: c.id + ":" + c.got });
      hide = setTimeout(() => onHide?.(), Math.max(2, captionSec) * 1000);
    }
    const volume = Math.min(1, Math.max(0, (Number(c.volume) || 80) / 100));
    if (c.mute) {
      // read out somewhere else (the panel): only the caption's time here
      playing = { token, stop: () => clearTimeout(safety) };
      safety = setTimeout(done, Math.max(2, captionSec) * 1000);
      return;
    }
    if (c.engine === "elevenlabs" && c.tts) {
      const a = new Audio(c.tts);
      a.volume = volume;
      playing = {
        token,
        stop: () => {
          clearTimeout(safety);
          a.onended = a.onerror = null;
          a.pause();
          a.removeAttribute("src");
          a.load();
        },
      };
      a.onended = a.onerror = done;
      a.play().catch(done);
    } else if (synth && c.speak) {
      const u = new SpeechSynthesisUtterance(c.speak);
      u.lang = c.lang || "id-ID";
      const v = pickVoice(u.lang, c.voice);
      if (v) u.voice = v;
      u.rate = Math.min(2, Math.max(0.5, (Number(c.rate) || 100) / 100));
      u.volume = volume;
      playing = {
        token,
        stop: () => {
          clearTimeout(safety);
          u.onend = u.onerror = null;
          synth.cancel();
        },
      };
      let started = false;
      u.onstart = () => {
        started = true;
      };
      u.onend = u.onerror = done;
      synth.cancel(); // a stuck earlier utterance would block this one
      synth.speak(u);
      // some browser sources never start speaking (no voice, muted engine): move on quickly
      // instead of holding the queue for the full safety time
      const wd = setTimeout(() => {
        if (!started && playing?.token === token) {
          playing?.stop();
          done();
        }
      }, 3000);
      const stopSpeech = playing.stop;
      playing.stop = () => {
        clearTimeout(wd);
        stopSpeech();
      };
    } else {
      playing = { token, stop: () => clearTimeout(safety) };
      safety = setTimeout(done, Math.max(2, captionSec) * 1000);
      return;
    }
    safety = setTimeout(() => {
      const p = playing;
      if (p && p.token === token) {
        p.stop();
        playing = null;
        next();
      }
    }, 30000);
  };

  return {
    push(c) {
      queue.push({ ...c, got: Date.now() });
      while (queue.length > 3) queue.shift();
      next();
    },
    gate(busy) {
      if (busy) {
        stop(); // a donation cuts the comment short
        clearTimeout(hide);
        onHide?.();
      } else next();
    },
    destroy() {
      alive = false;
      stop();
      clearTimeout(hide);
      onHide?.();
    },
  };
}
