// Reading a live through Euler Stream's own WebSocket (wss://ws.eulerstream.com): Euler connects
// to TikTok and passes the events on, so TikTok never sees this server's address. Chosen with
// LIVEBRIDGE_MODE=euler; the API key stays in this process (never logged, never sent to a page).
//
// The events come as JSON (the decoded TikTok protobuf), bundled: { messages: [{ type, data }] }.

export const EULER_WS = process.env.EULER_WS_URL || "wss://ws.eulerstream.com";

// Close codes Euler uses (see @eulerstream/euler-websocket-sdk ClientCloseCode)
export const CLOSE = {
  STREAM_END: 4005,
  NO_MESSAGES: 4006,
  BAD_OPTIONS: 4400,
  BAD_AUTH: 4401,
  NO_PERMISSION: 4403,
  NOT_LIVE: 4404,
  KEEPALIVE: 4408,
  TOO_MANY: 4429,
  TIKTOK_CLOSED: 4500,
  MAX_LIFETIME: 4555,
  WEBCAST_FETCH: 4556,
  ROOM_INFO_FETCH: 4557,
};

export function eulerUrl(user, key) {
  const q = new URLSearchParams({ uniqueId: user, apiKey: key, "features.bundleEvents": "true" });
  return `${EULER_WS}?${q}`;
}

// anything that might print the URL must not carry the key
export const hideKey = (text, key) => (key ? String(text).split(key).join("<key>") : String(text));

// One frame -> its messages ({ type, data }), whatever the bundling.
export function framesOf(raw) {
  let d;
  try {
    d = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8"));
  } catch {
    return [];
  }
  if (Array.isArray(d?.messages)) return d.messages;
  if (Array.isArray(d)) return d;
  return d && typeof d.type === "string" ? [d] : [];
}
