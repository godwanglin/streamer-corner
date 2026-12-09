import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { CANVAS, GiftListContext, Widget, createBus, donationGate, useGiftCatalog } from "./widgets.jsx";
import { useOverlayEvents } from "./useOverlayEvents.js";
import { DonationStylesContext } from "./donationStyle.js";

const PreviewTools = lazy(() => import("./PreviewTools.jsx"));

// What TikTok LIVE Studio / OBS loads: the widgets on a transparent page, scaled to the
// browser source. ?item=<id> shows one widget alone, filling the source.
export default function OverlayPage() {
  const { token } = useParams();
  const [params] = useSearchParams();
  const only = params.get("item");
  const preview = ["true", "1"].includes(params.get("preview"));
  const [bg, setBg] = useState("check");
  const [overlay, setOverlay] = useState(null);
  const [gone, setGone] = useState(false);
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
  const bus = useMemo(createBus, []);
  // the Musik widget tells the server when a song ended or could not play
  bus.musicReport = (id, event) =>
    fetch(`/api/overlay/${token}/music`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, event }) }).catch(() => {});
  // a media share pauses the requested song while it plays
  bus.musicHold = (on) => bus.musicReport("", on ? "hold" : "release");
  // a donation being read out makes the panel's music quieter (when "kecilkan musik" is on)
  useEffect(() => {
    let sent = false;
    const on = (busy) => {
      if (busy === sent) return;
      sent = busy;
      bus.musicReport("", busy ? "duck" : "unduck");
    };
    donationGate.subs.add(on);
    return () => {
      donationGate.subs.delete(on);
      if (sent) bus.musicReport("", "unduck");
    };
  }, [bus]);
  const catalog = useGiftCatalog();

  useEffect(() => {
    document.documentElement.classList.add("overlay-mode");
    const onResize = () => setView({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => {
      document.documentElement.classList.remove("overlay-mode");
      window.removeEventListener("resize", onResize);
    };
  }, []);

  // only the newest load may apply its answer; a retry timer never outlives the page
  const loadSeq = useRef(0);
  const retry = useRef(null);
  const load = useCallback(() => {
    clearTimeout(retry.current);
    const seq = ++loadSeq.current;
    fetch(`/api/overlay/${token}`, { cache: "no-store" })
      .then((r) => {
        if (r.status === 404) {
          if (seq === loadSeq.current) setGone(true);
          return null;
        }
        return r.ok ? r.json() : Promise.reject(new Error(String(r.status)));
      })
      .then((o) => {
        if (!o || seq !== loadSeq.current) return;
        setOverlay(o);
        if (o.state) bus.emit({ type: "state", ...o.state }); // numbers the game reported before this page opened
        if (o.music) bus.emit({ type: "music", ...o.music, got: Date.now() }); // the song playing now
      })
      .catch(() => {
        if (seq !== loadSeq.current) return;
        retry.current = setTimeout(load, 2000); // a failed first load would leave the page blank forever
      });
  }, [token, bus]);

  useEffect(() => {
    load();
    return () => {
      loadSeq.current++; // answers still on the way are ignored
      clearTimeout(retry.current);
    };
  }, [load]);
  useOverlayEvents(gone ? null : token, {
    onGift: (g) => bus.emit({ ...g, type: "gift" }),
    onDonation: (d) => bus.emit({ type: "donation", ...d }),
    onComment: (c) => bus.emit({ type: "comment", ...c }),
    onState: (s) => bus.emit({ type: "state", ...s }),
    onMusic: (m) => bus.emit({ type: "music", ...m, got: Date.now() }),
    onMusicNote: (n) => bus.emit({ type: "musicNote", ...n }),
    onLayout: load,
    onRevoked: () => {
      setGone(true);
      setOverlay(null);
    },
  });

  if (!overlay || gone) return null;
  return (
    <DonationStylesContext.Provider value={overlay.donationStyles || NO_STYLES}>
      <GiftListContext.Provider value={overlay.giftList || NO_STYLES}>
        <Stage overlay={overlay} only={only} view={view} bus={bus} catalog={catalog} bg={preview ? bg : ""} />
      </GiftListContext.Provider>
      {preview && (
        <Suspense fallback={null}>
          <PreviewTools overlay={overlay} bg={bg} setBg={setBg} />
        </Suspense>
      )}
    </DonationStylesContext.Provider>
  );
}

const NO_STYLES = [];

function Stage({ overlay, only, view, bus, catalog, bg }) {
  const stageClass = "ov-stage" + (bg ? ` pv-bg-${bg}` : "");
  const canvas = CANVAS[overlay.aspect] || CANVAS["16:9"];
  const items = (overlay.items || []).filter((i) => !i.hidden);

  if (only) {
    const item = items.find((i) => i.id === only);
    if (!item) return null;
    const scale = Math.min(view.w / item.w, view.h / item.h);
    return (
      <div className={stageClass}>
        <div className="ov-canvas" style={{ width: item.w, height: item.h, transform: `scale(${scale})` }}>
          <div className="ov-box" style={{ left: 0, top: 0, width: item.w, height: item.h }}>
            <Widget item={item} bus={bus} catalog={catalog} />
          </div>
        </div>
      </div>
    );
  }

  const scale = Math.min(view.w / canvas.w, view.h / canvas.h);
  const left = (view.w - canvas.w * scale) / 2;
  const top = (view.h - canvas.h * scale) / 2;
  return (
    <div className={stageClass}>
      <div className="ov-canvas" style={{ width: canvas.w, height: canvas.h, transform: `translate(${left}px, ${top}px) scale(${scale})` }}>
        {items.map((item) => (
          <div key={item.id} className="ov-box" style={{ left: item.x, top: item.y, width: item.w, height: item.h }}>
            <Widget item={item} bus={bus} catalog={catalog} />
          </div>
        ))}
      </div>
    </div>
  );
}
