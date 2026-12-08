// Turns a media-share link from a donation into something the overlay can play.
// Only http(s) links are accepted, and only hosts we know how to embed. Anything else
// (a file host, a shortened link, a made-up URL) is dropped rather than iframed.

const YOUTUBE_HOSTS = ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"];

const videoId = (url) => {
  const host = url.hostname.replace(/^www\./, "");
  if (host === "youtu.be") return url.pathname.slice(1).split("/")[0];
  if (YOUTUBE_HOSTS.includes(url.hostname)) {
    if (url.pathname === "/watch") return url.searchParams.get("v") || "";
    const parts = url.pathname.split("/").filter(Boolean);
    if (["embed", "shorts", "live", "v"].includes(parts[0])) return parts[1] || "";
  }
  return "";
};

const parse = (raw) => {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url;
  } catch {
    return null;
  }
};

// What we can work out from the link alone. YouTube's odd shapes (attribution_link,
// /watch without v) come back as null and are resolved through oEmbed instead.
export function mediaEmbed(type, raw) {
  const url = parse(raw);
  if (!url) return null;
  const kind = String(type || "").toLowerCase();

  // A direct file, the way Sociabuzz forwards a TikTok or Instagram share.
  if (kind === "video" || kind === "mp4") return { kind: "video", src: url.href };

  if (kind === "youtube" || kind === "shorts") {
    const id = videoId(url);
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    return { kind: "youtube", videoId: id, shorts: kind === "shorts" || url.pathname.startsWith("/shorts/") };
  }

  const host = url.hostname.replace(/^www\./, "");
  if (kind === "tiktok") {
    const [, name, video, id] = url.pathname.split("/");
    if (host !== "tiktok.com" || !name?.startsWith("@") || video !== "video" || !/^\d{6,}$/.test(id || "")) return null;
    return { kind: "video", src: `https://www.tiktok.com/player/v1/${id}?autoplay=1` };
  }
  if (kind === "instagram" || kind === "reels" || kind === "reel") {
    const parts = url.pathname.split("/").filter(Boolean);
    const at = parts.findIndex((p) => p === "reel" || p === "p" || p === "tv");
    if (!host.endsWith("instagram.com") || at < 0 || !/^[A-Za-z0-9_-]+$/.test(parts[at + 1] || "")) return null;
    return { kind: "video", src: `https://www.instagram.com/${parts[at]}/${parts[at + 1]}/embed/` };
  }
  if (kind === "twitch" && (host === "twitch.tv" || host === "clips.twitch.tv")) {
    const parent = window.location.hostname;
    if (host === "clips.twitch.tv") {
      const slug = url.pathname.split("/").filter(Boolean)[0];
      return slug ? { kind: "video", src: `https://clips.twitch.tv/embed?clip=${slug}&parent=${parent}&autoplay=true&muted=true` } : null;
    }
    const clip = url.pathname.match(/^\/[^/]+\/clip\/([^/]+)/);
    if (clip) return { kind: "video", src: `https://clips.twitch.tv/embed?clip=${clip[1]}&parent=${parent}&autoplay=true&muted=true` };
    const channel = url.pathname.split("/").filter(Boolean)[0];
    return channel ? { kind: "video", src: `https://player.twitch.tv/?channel=${channel}&parent=${parent}&autoplay=true&muted=true` } : null;
  }
  if (kind === "image" || kind === "gif") return { kind: "image", src: url.href };
  return null;
}

const oembedCache = new Map();

// YouTube's own oEmbed answers with the video id for every link shape it accepts,
// and needs no API key. The result is cached; a failure just means no video.
export async function resolveYouTube(raw) {
  if (oembedCache.has(raw)) return oembedCache.get(raw);
  const pending = (async () => {
    try {
      const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(raw)}`);
      if (!res.ok) return null;
      const id = String((await res.json())?.html || "").match(/\/embed\/([A-Za-z0-9_-]+)/)?.[1];
      return id ? mediaEmbed("youtube", `https://youtu.be/${id}`) : null;
    } catch {
      return null;
    }
  })();
  if (oembedCache.size >= 100) oembedCache.delete(oembedCache.keys().next().value); // oldest first
  oembedCache.set(raw, pending);
  // a failed lookup (network blip) is not remembered, so the same link can work next time
  pending.then((r) => {
    if (r === null && oembedCache.get(raw) === pending) oembedCache.delete(raw);
  });
  return pending;
}
