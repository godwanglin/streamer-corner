import { useEffect, useState } from "react";

// The panel's look: "blox" (the game's gold and brown, the default) or "standard" (a plain
// dark dashboard). Kept per browser; index.html applies it before the first paint.
export const THEMES = [
  { id: "blox", label: "Blox Vacuum", hint: "Gaya game: cokelat, emas, tombol tebal, font Fredoka." },
  { id: "standard", label: "Standar", hint: "Gaya dashboard umum: gelap netral, aksen biru, font Inter." },
];
const KEY = "bv.theme";

export function getTheme() {
  return document.documentElement.dataset.theme === "standard" ? "standard" : "blox";
}

export function setTheme(id) {
  if (id === "standard") document.documentElement.dataset.theme = "standard";
  else delete document.documentElement.dataset.theme;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* private window: only for this visit */
  }
  window.dispatchEvent(new Event("bv-theme"));
}

export function useTheme() {
  const [theme, set] = useState(getTheme);
  useEffect(() => {
    const on = () => set(getTheme());
    const onStorage = (e) => {
      if (e.key !== KEY) return;
      if (e.newValue === "standard") document.documentElement.dataset.theme = "standard";
      else delete document.documentElement.dataset.theme;
      on();
    };
    window.addEventListener("bv-theme", on);
    window.addEventListener("storage", onStorage); // another tab switched it
    return () => {
      window.removeEventListener("bv-theme", on);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return [theme, setTheme];
}
