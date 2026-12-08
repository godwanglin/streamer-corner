import { createContext, useContext, useMemo } from "react";

// A donation style is how the Donasi widget looks, set separately for a plain donation
// ("text") and one that carries a media share ("media"). Everything a streamer saved goes
// through normalizeStyle before it is drawn, so a broken or hand-edited value never reaches
// the page: colours must be #rrggbb, choices must be in their list, numbers are clamped.

export const FONTS = [
  { name: "Fredoka", q: "Fredoka:wght@400;500;600;700" },
  { name: "Poppins", q: "Poppins:wght@400;600;700;800" },
  { name: "Montserrat", q: "Montserrat:wght@400;600;700;800" },
  { name: "Nunito", q: "Nunito:wght@400;600;700;800" },
  { name: "Rubik", q: "Rubik:wght@400;600;700;800" },
  { name: "Baloo 2", q: "Baloo+2:wght@400;600;700;800" },
  { name: "Oswald", q: "Oswald:wght@400;600;700" },
  { name: "Bebas Neue", q: "Bebas+Neue" },
  { name: "Lilita One", q: "Lilita+One" },
  { name: "Titan One", q: "Titan+One" },
  { name: "Luckiest Guy", q: "Luckiest+Guy" },
  { name: "Bangers", q: "Bangers" },
  { name: "Permanent Marker", q: "Permanent+Marker" },
  { name: "Pacifico", q: "Pacifico" },
  { name: "Press Start 2P", q: "Press+Start+2P" },
];
const FONT_NAMES = FONTS.map((f) => f.name);

const loaded = new Set(["Fredoka"]); // index.html already loads Fredoka
export function loadFont(name) {
  const f = FONTS.find((x) => x.name === name);
  if (!f || loaded.has(name)) return;
  loaded.add(name);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${f.q}&display=swap`;
  document.head.appendChild(link);
}

export const ANIM_IN = [
  ["pop", "Meletup"], ["bounce", "Memantul"], ["zoom", "Membesar"], ["fade", "Muncul pelan"],
  ["slide-up", "Naik dari bawah"], ["slide-down", "Turun dari atas"], ["slide-left", "Masuk dari kanan"], ["slide-right", "Masuk dari kiri"], ["none", "Tanpa animasi"],
];
export const ANIM_OUT = [
  ["shrink", "Mengecil"], ["fade", "Hilang pelan"], ["slide-up", "Naik ke atas"], ["slide-down", "Turun ke bawah"],
  ["slide-left", "Keluar ke kiri"], ["slide-right", "Keluar ke kanan"], ["none", "Langsung hilang"],
];
export const WEIGHTS = [["400", "Normal"], ["600", "Agak tebal"], ["700", "Tebal"], ["800", "Sangat tebal"]];

// ------------------------------------------------------------------ schema

const C = (d) => ({ t: "color", d });
const N = (d, min, max) => ({ t: "num", d, min, max });
const E = (d, opts) => ({ t: "enum", d, opts });
const B = (d) => ({ t: "bool", d });
const S = (d, max) => ({ t: "str", d, max });

const element = (text, size, color, weight, outline, lines) => ({
  show: B(true), text: S(text, 80), size: N(size, 8, 240), color: C(color),
  weight: E(weight, WEIGHTS.map((w) => w[0])), font: E("", ["", ...FONT_NAMES]),
  outline: N(outline, 0, 14), outlineColor: C("#1c1008"), shadow: B(false),
  italic: B(false), upper: B(false), lines: N(lines, 1, 6),
});

const MODE = {
  w: N(760, 200, 1920), h: N(220, 80, 1920),
  font: E("Fredoka", FONT_NAMES),
  layout: E("row", ["row", "row-reverse", "column"]),
  align: E("left", ["left", "center", "right"]),
  order: E("name", ["name", "amount"]),
  padding: N(16, 0, 160), gap: N(22, 0, 120),
  card: {
    bg: E("gradient", ["none", "solid", "gradient"]), color1: C("#7fe07a"), color2: C("#2f9d3a"),
    angle: N(180, 0, 360), opacity: N(100, 0, 100),
    borderW: N(6, 0, 30), borderColor: C("#1c1008"), radius: N(34, 0, 400),
    shadow: E("hard", ["none", "soft", "hard", "glow"]), shadowColor: C("#1c1008"), gloss: B(true),
  },
  badge: {
    show: B(true), kind: E("text", ["text", "image"]), text: S("Rp", 8), assetId: S("", 32),
    size: N(150, 20, 500), textSize: N(62, 8, 300), textColor: C("#1c1008"),
    fill: E("gradient", ["none", "solid", "gradient"]), color1: C("#fff9ea"), color2: C("#f6ce96"),
    shape: E("circle", ["circle", "rounded", "square"]), borderW: N(5, 0, 30), borderColor: C("#1c1008"),
    wiggle: B(false),
  },
  name: element("{nama}", 34, "#fff3a0", "700", 3, 1),
  amount: element("{nominal}", 58, "#ffffff", "700", 3, 1),
  message: element("{pesan}", 26, "#1c1008", "600", 0, 2),
  media: {
    pos: E("top", ["top", "bottom"]), size: N(65, 20, 90),
    radius: N(22, 0, 200), borderW: N(5, 0, 30), borderColor: C("#1c1008"),
  },
  anim: { in: E("pop", ANIM_IN.map((a) => a[0])), out: E("shrink", ANIM_OUT.map((a) => a[0])) },
};

const HEX = /^#[0-9a-f]{6}$/i;
const ASSET = /^[a-f0-9]{32}$/;

function clean(schema, raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const [k, f] of Object.entries(schema)) {
    const v = src[k];
    if (!f.t) out[k] = clean(f, v);
    else if (f.t === "color") out[k] = typeof v === "string" && HEX.test(v) ? v.toLowerCase() : f.d;
    else if (f.t === "num") out[k] = Number.isFinite(Number(v)) && v !== "" && v !== null ? Math.min(f.max, Math.max(f.min, Math.round(Number(v)))) : f.d;
    else if (f.t === "enum") out[k] = f.opts.includes(String(v)) ? String(v) : f.d;
    else if (f.t === "bool") out[k] = typeof v === "boolean" ? v : f.d;
    else if (f.t === "str") out[k] = typeof v === "string" ? v.slice(0, f.max) : f.d;
  }
  return out;
}

export function normalizeMode(raw, isMedia) {
  const m = clean(MODE, isMedia && raw?.h === undefined ? { ...raw, h: 640 } : raw);
  if (!ASSET.test(m.badge.assetId)) m.badge.assetId = "";
  return m;
}

export function normalizeStyle(raw) {
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" && raw.name.trim() ? raw.name.slice(0, 40) : "Gaya donasi",
    text: normalizeMode(raw?.text, false),
    media: normalizeMode(raw?.media, true),
  };
}

// deep merge for templates: only the values that differ from the default are written out
const merge = (base, over) => {
  if (!over || typeof over !== "object") return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = v && typeof v === "object" && !Array.isArray(v) ? merge(base?.[k] || {}, v) : v;
  return out;
};

// ------------------------------------------------------------------ templates

const tpl = (id, name, desc, both, textOnly = {}, mediaOnly = {}) => ({
  id, name, desc,
  style: normalizeStyle({ name, text: merge(both, textOnly), media: merge(merge(both, { h: 640 }), mediaOnly) }),
});

export const TEMPLATES = [
  tpl("hijau", "Klasik Hijau", "Kartu hijau tebal bergaya game, seperti bawaan.", {}),
  tpl("emas", "Emas Game", "Oranye keemasan, sama dengan notifikasi gift.", {
    card: { color1: "#ffc436", color2: "#ec8a12" },
    badge: { text: "💰", textSize: 76 },
    name: { color: "#fff3a0" },
    message: { color: "#3a2314" },
  }),
  tpl("neon", "Neon Malam", "Gelap dengan garis neon yang menyala.", {
    font: "Montserrat",
    card: { bg: "gradient", color1: "#1b1035", color2: "#0b0618", angle: 135, opacity: 92, borderW: 4, borderColor: "#ff3df0", radius: 24, shadow: "glow", shadowColor: "#ff3df0", gloss: false },
    badge: { text: "💎", textSize: 70, fill: "solid", color1: "#22124a", borderW: 4, borderColor: "#3df7ff", size: 130 },
    name: { color: "#3df7ff", outline: 0, shadow: true, size: 30, upper: true },
    amount: { color: "#ffffff", outline: 0, shadow: true, weight: "800", size: 56 },
    message: { color: "#e6dcff", weight: "400", size: 24 },
    media: { borderColor: "#ff3df0", borderW: 4, radius: 16 },
    anim: { in: "zoom", out: "fade" },
  }),
  tpl("minimalis", "Minimalis Putih", "Bersih dan tenang, cocok untuk stream santai.", {
    font: "Poppins",
    card: { bg: "solid", color1: "#ffffff", borderW: 0, radius: 18, shadow: "soft", shadowColor: "#000000", gloss: false },
    badge: { text: "Rp", fill: "solid", color1: "#111827", textColor: "#ffffff", borderW: 0, size: 110, textSize: 40, shape: "rounded" },
    name: { color: "#6b7280", outline: 0, weight: "600", size: 26 },
    amount: { color: "#111827", outline: 0, weight: "800", size: 50 },
    message: { color: "#374151", weight: "400", size: 22 },
    media: { borderW: 0, radius: 12 },
    anim: { in: "slide-up", out: "fade" },
  }),
  tpl("pink", "Gelembung Pink", "Pastel lucu dengan sudut super bulat.", {
    font: "Baloo 2",
    card: { color1: "#ffd1ec", color2: "#ff8fcf", borderW: 5, borderColor: "#7a1f5c", radius: 60, shadowColor: "#7a1f5c" },
    badge: { text: "💖", textSize: 72, color1: "#ffffff", color2: "#ffe3f3", borderColor: "#7a1f5c", wiggle: true },
    name: { color: "#7a1f5c", outline: 0, weight: "800" },
    amount: { color: "#ffffff", outlineColor: "#7a1f5c", weight: "800" },
    message: { color: "#5a1344" },
    media: { borderColor: "#7a1f5c", radius: 40 },
    anim: { in: "bounce", out: "shrink" },
  }),
  tpl("retro", "Retro Pixel", "Huruf piksel ala game jadul, kotak tegas.", {
    font: "Press Start 2P",
    card: { bg: "solid", color1: "#1d2b53", borderW: 6, borderColor: "#ffec27", radius: 0, shadow: "hard", shadowColor: "#000000", gloss: false },
    badge: { text: "$", fill: "solid", color1: "#ff004d", textColor: "#ffffff", shape: "square", borderColor: "#ffec27", size: 120, textSize: 50 },
    name: { color: "#29adff", outline: 0, size: 22, weight: "400" },
    amount: { color: "#ffec27", outline: 0, size: 40, weight: "400" },
    message: { color: "#fff1e8", size: 16, weight: "400", lines: 3 },
    media: { radius: 0, borderColor: "#ffec27" },
    anim: { in: "slide-right", out: "slide-left" },
  }),
  tpl("teks", "Teks Saja", "Tanpa kartu, hanya tulisan bergaris di tengah.", {
    font: "Luckiest Guy", layout: "column", align: "center", gap: 6,
    card: { bg: "none", borderW: 0, shadow: "none", gloss: false },
    badge: { show: false },
    name: { text: "{nama} donasi", color: "#ffe14a", outline: 4, weight: "400", size: 40 },
    amount: { color: "#ffffff", outline: 5, size: 72, weight: "400" },
    message: { color: "#ffffff", outline: 3, size: 30, weight: "400" },
    media: { borderW: 0 },
    anim: { in: "zoom", out: "fade" },
  }),
];

export const DEFAULT_STYLE = TEMPLATES[0].style;

// ------------------------------------------------------------------ helpers for drawing

export const rupiah = (n) => "Rp" + Number(n || 0).toLocaleString("id-ID");

export function fillText(template, ev) {
  return String(template || "")
    .replaceAll("{nama}", ev.name || "Seseorang")
    .replaceAll("{nominal}", rupiah(ev.amount))
    .replaceAll("{angka}", Number(ev.amount || 0).toLocaleString("id-ID"))
    .replaceAll("{pesan}", ev.message || "")
    .trim();
}

export function rgba(hex, alpha = 1) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function fillCss(kind, c1, c2, angle = 180, alpha = 1, radial = false) {
  if (kind === "none") return "transparent";
  if (kind === "solid") return rgba(c1, alpha);
  return radial
    ? `radial-gradient(${rgba(c1, alpha)}, ${rgba(c2, alpha)})`
    : `linear-gradient(${angle}deg, ${rgba(c1, alpha)}, ${rgba(c2, alpha)})`;
}

export function outlineCss(px, color, shadow) {
  const parts = [];
  if (px > 0) {
    const o = px;
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [0, 1], [-1, 0], [1, 0]]) parts.push(`${x * o}px ${y * o}px 0 ${color}`);
    parts.push(`0 ${Math.round(o * 1.6)}px 0 ${color}`);
  }
  if (shadow) parts.push(`0 0 12px ${rgba(color === "#1c1008" ? "#000000" : color, 0.9)}`, `0 2px 6px rgba(0,0,0,.6)`);
  return parts.length ? parts.join(", ") : "none";
}

// ------------------------------------------------------------------ shared list for widgets

// The account's saved styles, as the overlay page and the editor preview know them.
export const DonationStylesContext = createContext([]);

export function useDonationStyle(styleId) {
  const list = useContext(DonationStylesContext);
  const found = (styleId && list.find((s) => s.id === styleId)) || list[0];
  return useMemo(() => (found ? normalizeStyle(found) : DEFAULT_STYLE), [found]);
}

export const newStyleId = () => Math.random().toString(36).slice(2, 10);
