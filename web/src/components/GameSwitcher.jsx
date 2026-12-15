import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { useGame } from "../games.jsx";

const initials = (name) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");

function GameMark({ game }) {
  const [broken, setBroken] = useState(false);
  if (game?.logo && !broken) {
    return <img className="brand-mark game-mark game-logo" src={game.logo} alt="" aria-hidden onError={() => setBroken(true)} />;
  }
  return <span className="brand-mark game-mark" aria-hidden>{game?.name ? initials(game.name) : "?"}</span>;
}

function stateOf(g, playing) {
  if (g.id === playing) return { cls: "on", text: "sedang dimainkan" };
  if (!g.ready) return { cls: "soon", text: "belum tersambung" };
  return { cls: "off", text: "siap" };
}

// Sits where the brand used to be: shows the game the panel is set to and switches it.
export default function GameSwitcher() {
  const { games, playing, game, select } = useGame();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => root.current && !root.current.contains(e.target) && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  useEffect(() => {
    if (open) setActive(Math.max(0, games.findIndex((g) => g.id === game?.id)));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (i) => {
    if (games[i]) select(games[i].id);
    setOpen(false);
  };
  const onKeyDown = (e) => {
    if (!open) {
      if (["ArrowDown", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "Escape") setOpen(false);
    else if (e.key === "ArrowDown") setActive((a) => Math.min(games.length - 1, a + 1));
    else if (e.key === "ArrowUp") setActive((a) => Math.max(0, a - 1));
    else if (e.key === "Enter") pick(active);
    else return;
    e.preventDefault();
  };

  const cur = game ? stateOf(game, playing) : null;
  return (
    <div className="game-switch" ref={root}>
      <span className="game-switch-label">Game</span>
      <button type="button" className={"game-switch-btn" + (open ? " open" : "")} aria-haspopup="listbox" aria-expanded={open}
        aria-controls={id} aria-label={game ? `Game: ${game.name}. Ganti game` : "Pilih game"}
        onClick={() => setOpen(!open)} onKeyDown={onKeyDown} disabled={!games.length}>
        <GameMark game={game} />
        <span className="game-switch-text">
          <b>{game?.name ?? "Memuat…"}</b>
          {cur && <small className={"game-state " + cur.cls}><i />{cur.text}</small>}
        </span>
        <ChevronsUpDown size={16} className="game-switch-chev" aria-hidden />
      </button>
      {open && (
        <div className="game-switch-panel" role="listbox" id={id}>
          {games.map((g, i) => {
            const s = stateOf(g, playing);
            const sel = g.id === game?.id;
            return (
              <div key={g.id} role="option" aria-selected={sel}
                className={"game-option" + (i === active ? " active" : "") + (sel ? " selected" : "")}
                onPointerEnter={() => setActive(i)} onClick={() => pick(i)}>
                <GameMark game={g} />
                <span className="game-switch-text">
                  <b>{g.name}</b>
                  <small className={"game-state " + s.cls}><i />{s.text}</small>
                </span>
                {sel && <Check size={16} strokeWidth={2.6} className="game-check" aria-hidden />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
