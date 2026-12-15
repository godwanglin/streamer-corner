import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "./api.js";

// The game the panel is set to. It only picks which game's rules a page shows and edits;
// gifts always follow the game the streamer is playing (the server knows from presence).
const GameContext = createContext(null);
const KEY = "bv.game";

const remembered = () => {
  try {
    return localStorage.getItem(KEY) || "";
  } catch {
    return "";
  }
};

export function GameProvider({ children }) {
  const guard = useRef(null);
  const [games, setGames] = useState([]);
  const [playing, setPlaying] = useState("");
  const [selectedId, setSelectedId] = useState(remembered);
  const [picked, setPicked] = useState(false); // chosen by hand in this tab

  const load = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    api("/api/games")
      .then((r) => {
        setGames(r?.games ?? []);
        setPlaying(r?.playing ?? "");
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", load);
    };
  }, [load]);

  // Opening the panel lands on the game being played; otherwise the last one chosen.
  useEffect(() => {
    if (!games.length || picked) return;
    const known = (id) => games.some((g) => g.id === id);
    const next = known(playing) ? playing : known(selectedId) ? selectedId : games[0].id;
    setPicked(true);
    if (next !== selectedId) setSelectedId(next);
  }, [games, playing, picked, selectedId]);

  const select = (id) => {
    if (id !== selectedId && guard.current && !guard.current()) return;
    setPicked(true);
    setSelectedId(id);
    try {
      localStorage.setItem(KEY, id);
    } catch {
      /* private mode: just not remembered */
    }
  };

  const game = games.find((g) => g.id === selectedId) ?? null;
  return <GameContext.Provider value={{ games, playing, game, select, guard }}>{children}</GameContext.Provider>;
}

export const useGame = () => useContext(GameContext) ?? { games: [], playing: "", game: null, select: () => {} };
