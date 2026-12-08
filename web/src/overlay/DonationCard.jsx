import { useEffect } from "react";
import { fillCss, fillText, loadFont, outlineCss, rgba } from "./donationStyle.js";

const RADIUS = { circle: "50%", rounded: "22%", square: "0" };

function cardShadow(card) {
  const list = [];
  if (card.gloss && card.bg !== "none") list.push("inset 0 6px 0 rgba(255,255,255,.4)", "inset 0 -8px 0 rgba(0,0,0,.14)");
  if (card.shadow === "hard") list.push(`0 ${Math.max(6, card.borderW + 3)}px 0 ${card.shadowColor}`);
  if (card.shadow === "soft") list.push(`0 12px 32px ${rgba(card.shadowColor, 0.35)}`);
  if (card.shadow === "glow") list.push(`0 0 28px ${rgba(card.shadowColor, 0.75)}`, `inset 0 0 18px ${rgba(card.shadowColor, 0.35)}`);
  return list.length ? list.join(", ") : "none";
}

function Line({ el, mode, text, className }) {
  if (!el.show || !text) return null;
  const font = el.font || mode.font;
  const clamp = el.lines > 1;
  return (
    <div
      className={"dn-line " + className + (clamp ? " clamp" : "")}
      style={{
        fontFamily: `"${font}", "Segoe UI", system-ui, sans-serif`,
        fontSize: el.size, color: el.color, fontWeight: el.weight,
        fontStyle: el.italic ? "italic" : "normal", textTransform: el.upper ? "uppercase" : "none",
        textShadow: outlineCss(el.outline, el.outlineColor, el.shadow),
        WebkitLineClamp: clamp ? el.lines : undefined,
      }}
    >
      {text}
    </div>
  );
}

function Badge({ badge, font }) {
  if (!badge.show) return null;
  const img = badge.kind === "image" && badge.assetId;
  return (
    <div
      className={"dn-badge" + (badge.wiggle ? " wiggle" : "")}
      style={{
        width: badge.size, height: badge.size, borderRadius: RADIUS[badge.shape],
        background: fillCss(badge.fill, badge.color1, badge.color2, 180, 1, true),
        border: badge.borderW ? `${badge.borderW}px solid ${badge.borderColor}` : "none",
        color: badge.textColor, fontSize: badge.textSize, fontFamily: `"${font}", "Segoe UI", system-ui, sans-serif`,
      }}
    >
      {img ? <img src={`/api/overlay-assets/${badge.assetId}`} alt="" /> : badge.text}
    </div>
  );
}

// One donation drawn in a style mode, at the mode's own size (w × h). The caller scales it to
// its box. `media` is the player element (or a placeholder) for a media share.
export function DonationCard({ mode, ev, media, leaving }) {
  useEffect(() => {
    for (const f of [mode.font, mode.name.font, mode.amount.font, mode.message.font]) if (f) loadFont(f);
  }, [mode.font, mode.name.font, mode.amount.font, mode.message.font]);

  const { card } = mode;
  const lines = {
    name: <Line key="n" el={mode.name} mode={mode} text={fillText(mode.name.text, ev)} className="name" />,
    amount: <Line key="a" el={mode.amount} mode={mode} text={fillText(mode.amount.text, ev)} className="amount" />,
  };
  const first = mode.order === "amount" ? ["amount", "name"] : ["name", "amount"];
  const justify = { left: "flex-start", center: "center", right: "flex-end" }[mode.align];
  const mediaBox = media && (
    <div
      className="dn-media"
      style={{
        flexBasis: `${mode.media.size}%`, borderRadius: mode.media.radius,
        border: mode.media.borderW ? `${mode.media.borderW}px solid ${mode.media.borderColor}` : "none",
      }}
    >
      {media}
    </div>
  );

  return (
    <div
      className={`dn-card in-${mode.anim.in}` + (leaving ? ` out-${mode.anim.out}` : "")}
      style={{
        width: mode.w, height: mode.h, padding: mode.padding, gap: mode.gap,
        background: fillCss(card.bg, card.color1, card.color2, card.angle, card.opacity / 100),
        border: card.borderW ? `${card.borderW}px solid ${card.borderColor}` : "none",
        borderRadius: card.radius, boxShadow: cardShadow(card),
      }}
    >
      {mode.media.pos === "top" && mediaBox}
      <div className="dn-row" style={{ flexDirection: mode.layout, gap: mode.gap, justifyContent: mode.layout === "column" ? "center" : justify, alignItems: mode.layout === "column" ? justify : "center" }}>
        <Badge badge={mode.badge} font={mode.font} />
        <div className="dn-text" style={{ textAlign: mode.align, alignItems: justify }}>
          {first.map((k) => lines[k])}
          <Line el={mode.message} mode={mode} text={fillText(mode.message.text, ev)} className="msg" />
        </div>
      </div>
      {mode.media.pos === "bottom" && mediaBox}
    </div>
  );
}

// Scales a card to fit a box of the given size, keeping its proportions.
export function FittedDonation({ width, height, mode, ...rest }) {
  const s = Math.min(width / mode.w, height / mode.h);
  return (
    <div className="dn-fit">
      <div style={{ width: mode.w * s, height: mode.h * s, flex: "none" }}>
        <div style={{ width: mode.w, height: mode.h, transform: `scale(${s})`, transformOrigin: "0 0" }}>
          <DonationCard mode={mode} {...rest} />
        </div>
      </div>
    </div>
  );
}

// What the editor and the thumbnails show where a real video would play.
export function MediaPlaceholder() {
  return (
    <div className="dn-media-fake">
      <span>▶</span>
      <em>Video media share</em>
    </div>
  );
}
