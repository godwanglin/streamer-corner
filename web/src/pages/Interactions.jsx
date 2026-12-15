import { useEffect, useMemo, useState } from "react";
import { ArrowRight, CloudCheck, Gift, Info, LoaderCircle, Plus } from "lucide-react";
import { api } from "../api.js";
import { RobloxBadge, useStreamerStatus } from "../useStatus.jsx";
import { ActionSelect, GiftSelect, ParamInput, PowerInput } from "../components/Dropdown.jsx";
import LiveTriggers from "./LiveTriggers.jsx";
import { Button } from "../components/Button.jsx";
import { GameProvider, useGame } from "../games.jsx";
import GameSwitcher from "../components/GameSwitcher.jsx";

const dots = (n) => n.toLocaleString("id-ID");

// The game picker only matters here, so the game list lives with this page.
export default function Interactions() {
  return (
    <GameProvider>
      <InteractionsPage />
    </GameProvider>
  );
}

function InteractionsPage() {
  const { game } = useGame();
  return game ? <GameRules key={game.id} /> : <div className="loading">Memuat game…</div>;
}

function GameRules() {
  const [actions, setActions] = useState([]);
  const [follow, setFollow] = useState(false); // 0 = use the value set in the game's own panel
  const [catalog, setCatalog] = useState([]); // TikTok gifts
  const [rules, setRules] = useState([]);
  const [savedKey, setSavedKey] = useState("[]");
  const [draft, setDraft] = useState(null); // { gift, action, value } while adding
  const [focusId, setFocusId] = useState(null); // rule whose amount field should grab focus
  const [status, setStatus] = useState({ text: "", ok: true });
  const [triggerPending, setTriggerPending] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const presence = useStreamerStatus();
  const { game, playing, guard } = useGame();
  const gameId = game?.id ?? "";
  const ready = game?.ready ?? false;
  const linked = presence?.linked ?? true;
  // a test only reaches the game the streamer is in, so it needs that game on screen
  const online = (presence?.robloxOnline ?? false) && playing === gameId;
  const q = `?game=${encodeURIComponent(gameId)}`;

  useEffect(() => {
    fetch("/tiktok-gifts/gifts.json").then((r) => r.json()).then(setCatalog).catch(() => {});
  }, []);

  useEffect(() => {
    if (!gameId) return;
    let alive = true;
    setDraft(null);
    setStatus({ text: "", ok: true });
    api(`/api/catalog${q}`).then((c) => {
      if (!alive) return;
      setActions(c.actions);
      setFollow(Boolean(c.followsGame));
    }).catch(() => {});
    api(`/api/streamer/interactions${q}`)
      .then((r) => {
        if (!alive) return;
        setLoaded(true);
        setRules(r?.items ?? []);
        setSavedKey(JSON.stringify(r?.items ?? []));
      })
      .catch((e) => alive && setStatus({ text: e.message, ok: false }));
    return () => {
      alive = false;
    };
  }, [gameId]); // eslint-disable-line react-hooks/exhaustive-deps

  const actionOf = (id) => actions.find((a) => a.id === id);
  const byId = useMemo(() => new Map(catalog.map((g) => [g.id, g])), [catalog]);
  const taken = useMemo(() => new Set(rules.map((r) => r.giftId)), [rules]);
  const dirty = JSON.stringify(rules) !== savedKey;

  useEffect(() => {
    guard.current = () => !busy && (!(dirty || draft || triggerPending) || window.confirm("Perubahan yang belum tersimpan akan hilang. Tetap ganti game?"));
    return () => { guard.current = null; };
  }, [guard, busy, draft, dirty, triggerPending]);

  const startAdd = () => {
    setDraft({ gift: null, action: actions[0]?.id ?? "", value: 0, power: 0 });
    setStatus({ text: "", ok: true });
  };
  const confirmAdd = () => {
    if (!draft?.gift) return;
    const id = draft.gift.id;
    setRules([...rules, { giftId: id, giftName: draft.gift.name, action: draft.action, value: draft.value, ...(draft.power ? { power: draft.power } : {}) }]);
    setDraft(null);
    if (actionOf(draft.action)?.param && !follow) setFocusId(id);
  };
  const setAction = (giftId, action) => setRules(rules.map((r) => (r.giftId === giftId ? { giftId: r.giftId, giftName: r.giftName, action, value: 0 } : r)));
  const setValue = (giftId, value) => setRules(rules.map((r) => (r.giftId === giftId ? { ...r, value } : r)));
  const setPower = (giftId, power) => setRules(rules.map((r) => {
    if (r.giftId !== giftId) return r;
    const { power: _old, ...rest } = r; // eslint-disable-line no-unused-vars
    return power ? { ...rest, power } : rest;
  }));
  const removeRule = (giftId) => setRules(rules.filter((r) => r.giftId !== giftId));

  // saved by itself a moment after the last change, like the live triggers below
  const [failure, setFailure] = useState(null);
  const failed = failure?.rules === rules;
  useEffect(() => {
    if (!loaded || !ready || !dirty || busy || failed) return;
    const timer = setTimeout(async () => {
      setBusy(true);
      setFailure(null);
      try {
        const r = await api(`/api/streamer/interactions${q}`, { method: "PUT", body: { items: rules } });
        const items = r.items ?? [];
        // Never replace newer edits with the response to an earlier save.
        setRules((current) => current === rules ? items : current);
        setSavedKey(JSON.stringify(items));
      } catch (e) {
        setSavedKey(null); // A lost response leaves the server state unknown.
        setFailure({ rules, message: e.message });
      } finally {
        setBusy(false);
      }
    }, 700);
    return () => clearTimeout(timer);
  }, [rules, loaded, ready, dirty, busy, failed, q]);
  const saveState = failed ? "error" : busy || dirty ? "saving" : "saved";

  const test = async (rule) => {
    const gift = byId.get(rule.giftId);
    try {
      await api(`/api/streamer/test-gift${q}`, {
        method: "POST",
        body: { giftId: rule.giftId, giftName: rule.giftName, coins: gift?.coins ?? 0, amount: 1, sender: "tes_panel" },
      });
      setStatus({ text: `Tes "${rule.giftName}" masuk antrean ${game?.name ?? "game"}.`, ok: true });
    } catch (e) {
      setStatus({ text: e.message, ok: false });
    }
  };

  return (
    <>
      <header className="gift-head">
        <div className="title-row">
          <h1>Interaksi gift</h1>
          <GameSwitcher />
        </div>
        <p>Pilih gift TikTok dan efeknya di game. {gameId === "bloxvacuum" ? "Gift yang tidak diatur memakai aturan bawaan game." : "Gift yang tidak diatur tidak memicu apa pun."}</p>
        <div className="presence-row">
          {!ready ? <span className="presence wait">Pratinjau saja</span> : presence?.robloxOnline && playing && playing !== gameId ? (
            <span className="presence off"><i /> Kamu belum masuk {game?.name}</span>
          ) : (
            <RobloxBadge status={presence} />
          )}
        </div>
      </header>

      {!linked && <div className="banner">Isi dulu username Roblox dan TikTok di Pengaturan supaya gift bisa masuk ke game.</div>}
      {game && !ready && (
        <div className="banner gift-note"><Info size={16} aria-hidden /><span>{game.name} belum tersambung ke panel. Efeknya bisa dilihat, tapi aturan belum bisa disimpan.</span></div>
      )}

      <section className="panel gift-panel">
        <div className="panel-head">
          <h2><Gift size={18} aria-hidden /> Aturan gift <span className="count">{rules.length}</span></h2>
          {ready && loaded && (
            <span className={"autosave " + (saveState === "error" ? "err" : saveState === "saving" ? "busy" : "ok")}>
              {saveState === "saving" ? <><LoaderCircle size={16} className="spin" aria-hidden /> Menyimpan…</>
                : saveState === "error" ? <>Gagal menyimpan</> : <><CloudCheck size={16} aria-hidden /> Tersimpan otomatis</>}
            </span>
          )}
          {!draft && (
            <Button variant="success" onClick={startAdd} disabled={!loaded || catalog.length === 0 || actions.length === 0}>
              <Plus size={16} aria-hidden /> Tambah interaksi
            </Button>
          )}
        </div>

        {follow && (
          <p className="hint value-hint">Kosongkan nilai untuk memakai pengaturan di panel game. Keybind di game tetap memakai nilai dari game, jadi tetap bisa jadi cadangan kalau web bermasalah.</p>
        )}

        {draft && (
          <div className="composer">
            <div className="composer-field">
              <span className="field-label">Kalau penonton kirim</span>
              <GiftSelect gifts={catalog} taken={taken} value={draft.gift}
                onChange={(gift) => setDraft({ ...draft, gift })} />
            </div>
            <span className="composer-arrow" aria-hidden><ArrowRight size={18} /></span>
            <div className="composer-field">
              <span className="field-label">Maka di game</span>
              <div className="effect-col">
                <ActionSelect actions={actions} value={draft.action}
                  onChange={(action) => setDraft({ ...draft, action, value: 0, power: 0 })} />
                {actionOf(draft.action)?.param && (
                  <ParamInput key={draft.action} param={actionOf(draft.action).param} value={draft.value} follow={follow}
                    autoFocus={draft.gift !== null && !follow}
                    onChange={(value) => setDraft({ ...draft, value })} />
                )}
                {actionOf(draft.action)?.power && (
                  <PowerInput key={draft.action + "-power"} power={actionOf(draft.action).power} value={draft.power}
                    onChange={(power) => setDraft({ ...draft, power })} />
                )}
              </div>
            </div>
            <div className="composer-actions">
              <Button onClick={confirmAdd} disabled={!draft.gift}>Tambah</Button>
              <Button variant="secondary" onClick={() => setDraft(null)}>Batal</Button>
            </div>
          </div>
        )}

        {rules.length === 0 && !draft && (
          <div className="empty-state compact">
            <div className="empty-icon" aria-hidden><Gift size={24} /></div>
            <span><b>Belum ada aturan gift</b><span className="dim">Klik “Tambah interaksi”, lalu pilih gift dan efeknya.</span></span>
          </div>
        )}

        <div className="rules">
          {rules.map((rule) => {
            const gift = byId.get(rule.giftId);
            return (
              <div className="rule" key={rule.giftId}>
                {gift ? <img src={"/" + gift.image} alt="" width="44" height="44" loading="lazy" /> : <div className="img-ph" />}
                <div className="rule-name">
                  <b>{rule.giftName}</b>
                  <span className="dim">{gift ? `${dots(gift.coins)} koin` : "gift lama"}</span>
                </div>
                <span className="arrow" aria-hidden><ArrowRight size={16} /></span>
                <div className="effect-col">
                  <ActionSelect compact actions={actions} value={rule.action} onChange={(a) => setAction(rule.giftId, a)} />
                  {actionOf(rule.action)?.param && (
                    <ParamInput key={rule.action} compact param={actionOf(rule.action).param} value={rule.value ?? 0} follow={follow}
                      autoFocus={rule.giftId === focusId}
                      onChange={(v) => setValue(rule.giftId, v)} />
                  )}
                  {actionOf(rule.action)?.power && (
                    <PowerInput key={rule.action + "-power"} compact power={actionOf(rule.action).power} value={rule.power ?? 0}
                      onChange={(v) => setPower(rule.giftId, v)} />
                  )}
                </div>
                <div className="rule-actions">
                <Button variant="secondary" size="sm" disabled={!ready || dirty || !online}
                  title={dirty ? "Simpan dulu" : !online ? "Masuk ke game Roblox dulu supaya tes bisa diterima" : "Kirim gift percobaan ke game"}
                  onClick={() => test(rule)}>Tes</Button>
                <Button variant="danger" size="sm" iconOnly aria-label={`Hapus ${rule.giftName}`} title="Hapus" onClick={() => removeRule(rule.giftId)}>
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
                    <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </Button>
                </div>
              </div>
            );
          })}
        </div>

        {!ready && dirty && <p className="dim">Pratinjau ini tidak disimpan.</p>}
        {failed && (
          <div className="savebar">
            <Button onClick={() => setFailure(null)}>Coba simpan lagi</Button>
            <span className="note">{failure.message}</span>
          </div>
        )}
        {status.text && <p className={status.ok ? "ok-text" : "note"}>{status.text}</p>}
      </section>

      {ready && actions.length > 0 && <LiveTriggers gameId={gameId} gameName={game?.name} follow={follow} onPending={setTriggerPending} key={gameId} actions={actions} online={online} />}
    </>
  );
}
