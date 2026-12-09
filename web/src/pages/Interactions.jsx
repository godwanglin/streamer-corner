import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Gift, Plus } from "lucide-react";
import { api } from "../api.js";
import { RobloxBadge, useStreamerStatus } from "../useStatus.jsx";
import { ActionSelect, GiftSelect, ParamInput } from "../components/Dropdown.jsx";
import LiveTriggers from "./LiveTriggers.jsx";
import { Button } from "../components/Button.jsx";

const dots = (n) => n.toLocaleString("id-ID");

export default function Interactions() {
  const [actions, setActions] = useState([]);
  const [catalog, setCatalog] = useState([]); // TikTok gifts
  const [rules, setRules] = useState([]);
  const [savedKey, setSavedKey] = useState("[]");
  const [draft, setDraft] = useState(null); // { gift, action, value } while adding
  const [focusId, setFocusId] = useState(null); // rule whose amount field should grab focus
  const [status, setStatus] = useState({ text: "", ok: true });
  const [busy, setBusy] = useState(false);
  const presence = useStreamerStatus();
  const linked = presence?.linked ?? true;
  const online = presence?.robloxOnline ?? false;

  useEffect(() => {
    api("/api/catalog").then((c) => setActions(c.actions)).catch(() => {});
    fetch("/tiktok-gifts/gifts.json").then((r) => r.json()).then(setCatalog).catch(() => {});
    api("/api/streamer/interactions")
      .then((r) => {
        setRules(r?.items ?? []);
        setSavedKey(JSON.stringify(r?.items ?? []));
      })
      .catch((e) => setStatus({ text: e.message, ok: false }));
  }, []);

  const actionOf = (id) => actions.find((a) => a.id === id);
  const byId = useMemo(() => new Map(catalog.map((g) => [g.id, g])), [catalog]);
  const taken = useMemo(() => new Set(rules.map((r) => r.giftId)), [rules]);
  const dirty = JSON.stringify(rules) !== savedKey;

  const startAdd = () => {
    setDraft({ gift: null, action: "Kotoran", value: 0 });
    setStatus({ text: "", ok: true });
  };
  const confirmAdd = () => {
    if (!draft?.gift) return;
    const id = draft.gift.id;
    setRules([...rules, { giftId: id, giftName: draft.gift.name, action: draft.action, value: draft.value }]);
    setDraft(null);
    if (actionOf(draft.action)?.param) setFocusId(id);
  };
  const setAction = (giftId, action) => setRules(rules.map((r) => (r.giftId === giftId ? { ...r, action, value: 0 } : r)));
  const setValue = (giftId, value) => setRules(rules.map((r) => (r.giftId === giftId ? { ...r, value } : r)));
  const removeRule = (giftId) => setRules(rules.filter((r) => r.giftId !== giftId));

  const save = async () => {
    setBusy(true);
    try {
      const r = await api("/api/streamer/interactions", { method: "PUT", body: { items: rules } });
      setRules(r?.items ?? []);
      setSavedKey(JSON.stringify(r?.items ?? []));
      setStatus({ text: "Tersimpan.", ok: true });
    } catch (e) {
      setStatus({ text: e.message, ok: false });
    } finally {
      setBusy(false);
    }
  };

  const test = async (rule) => {
    const gift = byId.get(rule.giftId);
    try {
      await api("/api/streamer/test-gift", {
        method: "POST",
        body: { giftId: rule.giftId, giftName: rule.giftName, coins: gift?.coins ?? 0, amount: 1, sender: "tes_panel" },
      });
      setStatus({ text: `Tes "${rule.giftName}" dikirim ke game.`, ok: true });
    } catch (e) {
      setStatus({ text: e.message, ok: false });
    }
  };

  return (
    <>
      <header>
        <h1>Interaksi gift</h1>
        <p>Atur gift TikTok mana memicu efek apa di game, juga follow, share, tap-tap, dan interaksi live lainnya. Gift yang tidak diatur memakai aturan bawaan game.</p>
        <div className="presence-row"><RobloxBadge status={presence} /></div>
      </header>

      {!linked && <div className="banner">Isi dulu username Roblox dan TikTok di Pengaturan supaya gift bisa masuk ke game.</div>}

      <section className="panel">
        <div className="panel-head">
          <h2><Gift size={18} aria-hidden /> Aturan gift <span className="count">{rules.length}</span></h2>
          {!draft && (
            <Button variant="success" onClick={startAdd} disabled={catalog.length === 0}>
              <Plus size={16} aria-hidden /> Tambah interaksi
            </Button>
          )}
        </div>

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
                  onChange={(action) => setDraft({ ...draft, action, value: 0 })} />
                {actionOf(draft.action)?.param && (
                  <ParamInput key={draft.action} param={actionOf(draft.action).param} value={draft.value}
                    autoFocus={draft.gift !== null}
                    onChange={(value) => setDraft({ ...draft, value })} />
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
          <div className="empty-state">
            <div className="empty-icon" aria-hidden><Gift size={34} /></div>
            <b>Belum ada interaksi</b>
            <span className="dim">Klik “Tambah interaksi” lalu pilih gift dan efeknya.</span>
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
                    <ParamInput key={rule.action} compact param={actionOf(rule.action).param} value={rule.value ?? 0}
                      autoFocus={rule.giftId === focusId}
                      onChange={(v) => setValue(rule.giftId, v)} />
                  )}
                </div>
                <Button variant="secondary" size="sm" disabled={dirty || !online}
                  title={dirty ? "Simpan dulu" : !online ? "Masuk ke game Roblox dulu supaya tes bisa diterima" : "Kirim gift percobaan ke game"}
                  onClick={() => test(rule)}>Tes</Button>
                <Button variant="danger" size="sm" iconOnly aria-label={`Hapus ${rule.giftName}`} title="Hapus" onClick={() => removeRule(rule.giftId)}>
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
                    <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </Button>
              </div>
            );
          })}
        </div>

        {(dirty || status.text) && (
          <div className="savebar">
            {dirty && <Button onClick={save} disabled={busy}>{busy ? "Menyimpan…" : "Simpan perubahan"}</Button>}
            {dirty && <span className="dim">Ada perubahan yang belum disimpan.</span>}
            {status.text && <span className={status.ok ? "ok-text" : "note"}>{status.text}</span>}
          </div>
        )}
      </section>

      {actions.length > 0 && <LiveTriggers actions={actions} online={online} />}
    </>
  );
}
