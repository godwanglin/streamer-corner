package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"bloxvacuum-streamerpanel/internal/store"
)

// Live triggers: things viewers do in the TikTok LIVE besides gifts (follow, share, tapping,
// joining, subscribing, sending an emote, a keyword in a comment, the viewer count reaching a
// number) run a game action the streamer picked, through the same queue as gifts. Every kind
// has a built-in limit per viewer, so one viewer cannot spam the game (following and
// unfollowing, sharing over and over), plus an optional cooldown per rule for everyone.

const (
	maxLiveTriggers = 40
	triggerReload   = 10 * time.Second // saved settings are picked up this fast
	shareAgain      = 5 * time.Minute  // the same viewer's next share counts after this
	emoteAgain      = 30 * time.Second
	keywordAgain    = 30 * time.Second
	maxLikeBurst    = 20 // taps that cross many thresholds at once run the action at most this often
)

// liveTriggerKinds, in the order the panel lists them.
var liveTriggerKinds = []string{"follow", "share", "like", "join", "subscribe", "emote", "keyword", "viewers"}

// game-facing names: what the game (and an overlay alert) shows as the "gift"
func triggerGiftName(t liveTrigger) string {
	switch t.Kind {
	case "follow":
		return "Follow"
	case "share":
		return "Share"
	case "like":
		return "Tap x" + strconv.Itoa(t.Every)
	case "join":
		return "Masuk live"
	case "subscribe":
		return "Subscribe"
	case "emote":
		return "Emote"
	case "keyword":
		return shorten("Komentar "+t.Word, 60)
	case "viewers":
		return strconv.Itoa(t.Every) + " penonton"
	}
	return t.Kind
}

type liveTrigger struct {
	ID       string  `json:"id"`
	Kind     string  `json:"kind"`
	On       bool    `json:"on"`
	Action   string  `json:"action"`
	Value    int     `json:"value"`           // the action's amount; 0 = game default
	Every    int     `json:"every,omitempty"` // like: taps per run; viewers: the count to reach
	Word     string  `json:"word,omitempty"`  // keyword: what a comment must contain
	Cooldown int     `json:"cooldown"`        // seconds before this rule runs again, for everyone
	Power    float64 `json:"power,omitempty"` // kick power for games that have one; 0 = game default
	game     string  // the game this rule belongs to (set on load, never from the panel)
}

var reTriggerID = regexp.MustCompile(`^[a-z0-9]{1,16}$`)

func cleanLiveTriggers(in []liveTrigger) ([]liveTrigger, error) {
	g, _ := findGame(defaultGameID)
	return cleanLiveTriggersFor(g, in)
}

// cleanLiveTriggersFor checks a list against one game's actions.
func cleanLiveTriggersFor(g Game, in []liveTrigger) ([]liveTrigger, error) {
	if len(in) > maxLiveTriggers {
		return nil, fmt.Errorf("maksimal %d interaksi", maxLiveTriggers)
	}
	out := make([]liveTrigger, 0, len(in))
	seen := map[string]bool{}
	for _, t := range in {
		known := false
		for _, k := range liveTriggerKinds {
			known = known || k == t.Kind
		}
		act, ok := g.action(t.Action)
		if !known || !ok {
			return nil, errors.New("interaksi tidak valid")
		}
		if !reTriggerID.MatchString(t.ID) || seen[t.ID] {
			t.ID = randomHex(6)
		}
		seen[t.ID] = true
		switch {
		case act.Param == nil || t.Value == 0 || !g.FollowsGame && t.Value == act.Param.Default:
			t.Value = 0
		case t.Value < act.Param.Min || t.Value > act.Param.Max:
			return nil, fmt.Errorf("jumlah %s harus %d–%d", act.Param.Unit, act.Param.Min, act.Param.Max)
		}
		switch {
		case act.Power == nil || t.Power == 0:
			t.Power = 0
		case t.Power < act.Power.Min || t.Power > act.Power.Max:
			return nil, fmt.Errorf("power harus %g–%g", act.Power.Min, act.Power.Max)
		default:
			t.Power = math.Round(t.Power*10) / 10
		}
		t.game = g.ID
		word := strings.ToLower(strings.TrimSpace(t.Word))
		t.Word = ""
		switch t.Kind {
		case "like":
			t.Every = clamp(t.Every, 10, 1_000_000)
		case "viewers":
			t.Every = clamp(t.Every, 2, 1_000_000)
		default:
			t.Every = 0
		}
		if t.Kind == "keyword" {
			if word == "" || len([]rune(word)) > 30 {
				return nil, errors.New("kata kunci harus 1–30 huruf")
			}
			t.Word = word
		}
		t.Cooldown = clamp(t.Cooldown, 0, 3600)
		out = append(out, t)
	}
	return out, nil
}

func (a *API) loadLiveTriggers(accountID int64) []liveTrigger {
	return a.loadLiveTriggersFor(accountID, defaultGameID)
}

func (a *API) loadLiveTriggersFor(accountID int64, gameID string) []liveTrigger {
	g, ok := findGame(gameID)
	if !ok {
		return []liveTrigger{}
	}
	raw, err := a.store.GameLiveTriggers(accountID, g.ID)
	if err != nil || raw == nil {
		return []liveTrigger{}
	}
	var list []liveTrigger
	if json.Unmarshal(raw, &list) != nil {
		return []liveTrigger{}
	}
	if clean, err := cleanLiveTriggersFor(g, list); err == nil {
		return clean
	}
	return []liveTrigger{}
}

type triggerMsg struct {
	account int64
	user    string // streamer's TikTok
	room    string // the broadcast: limits like "once per viewer" start over with a new one
	kind    string
	line    []byte
}

// what one broadcast has seen, per account
type triggerState struct {
	game     string // the game list was loaded for: the one the streamer plays
	list     []liveTrigger
	loadedAt time.Time
	room     string
	once     map[string]bool      // "follow:uid", "join:uid": already counted this live
	seenAt   map[string]time.Time // "share:uid", "emote:uid", "kw:id:uid": last counted
	taps     map[string]int64     // per like rule: taps not yet turned into a run
	reached  map[string]bool      // per viewers rule: reached this live
	lastRun  map[string]time.Time // per rule: for its cooldown
}

type triggerEngine struct {
	api   *API
	mu    sync.Mutex
	state map[int64]*triggerState
	// fire is swapped out in tests
	fire func(account int64, user string, t liveTrigger, sender string, amount int)
}

func (a *API) startLiveTriggers() {
	te := &triggerEngine{api: a, state: map[int64]*triggerState{}}
	te.fire = te.send
	a.triggers = te
	go func() {
		for m := range a.live.triggers {
			te.take(m)
		}
	}()
}

func newTriggerState() *triggerState {
	return &triggerState{
		once: map[string]bool{}, seenAt: map[string]time.Time{}, taps: map[string]int64{},
		reached: map[string]bool{}, lastRun: map[string]time.Time{},
	}
}

// forget drops the cached rules after a save, so they apply right away.
func (te *triggerEngine) forget(account int64) {
	te.mu.Lock()
	if st := te.state[account]; st != nil {
		st.loadedAt = time.Time{}
	}
	te.mu.Unlock()
}

type triggerIn struct {
	UID     string `json:"uid"`
	Handle  string `json:"handle"`
	Name    string `json:"name"`
	Text    string `json:"text"`
	Count   int64  `json:"count"`
	Viewers int64  `json:"viewers"`
}

func (te *triggerEngine) take(m triggerMsg) {
	var in triggerIn
	if json.Unmarshal(m.line, &in) != nil {
		return
	}
	now := time.Now()
	type run struct {
		t      liveTrigger
		amount int
	}
	var runs []run

	te.mu.Lock()
	st := te.state[m.account]
	if st == nil {
		st = newTriggerState()
		te.state[m.account] = st
	}
	if now.Sub(st.loadedAt) > triggerReload {
		te.mu.Unlock()
		game := te.api.playingGame(m.account) // outside the lock: database reads
		list := te.api.loadLiveTriggersFor(m.account, game)
		te.mu.Lock()
		if st.game != "" && st.game != game {
			// another game: its own rules, and counts from the last game do not carry over
			room := st.room
			*st = *newTriggerState()
			st.room = room
		}
		st.game, st.list, st.loadedAt = game, list, now
	}
	if m.room != "" && m.room != st.room {
		// a new broadcast: "once per viewer" and reached counts start over
		game, list, loaded := st.game, st.list, st.loadedAt
		*st = *newTriggerState()
		st.game, st.list, st.loadedAt, st.room = game, list, loaded, m.room
	}
	if len(st.once) > 50_000 {
		st.once = map[string]bool{}
	}
	if len(st.seenAt) > 20_000 {
		for k, at := range st.seenAt {
			if now.Sub(at) > shareAgain {
				delete(st.seenAt, k)
			}
		}
	}
	// per-viewer limits that do not depend on the rule
	viewerOK := func(key string, again time.Duration) bool {
		if in.UID == "" {
			return true
		}
		if again == 0 {
			if st.once[key+":"+in.UID] {
				return false
			}
			st.once[key+":"+in.UID] = true
			return true
		}
		k := key + ":" + in.UID
		if at, ok := st.seenAt[k]; ok && now.Sub(at) < again {
			return false
		}
		st.seenAt[k] = now
		return true
	}
	cooled := func(t liveTrigger) bool {
		return t.Cooldown == 0 || now.Sub(st.lastRun[t.ID]) >= time.Duration(t.Cooldown)*time.Second
	}
	counted := map[string]bool{} // a viewer limit is shared by all rules of one kind
	countOnce := func(key string, again time.Duration) bool {
		if v, ok := counted[key]; ok {
			return v
		}
		v := viewerOK(key, again)
		counted[key] = v
		return v
	}
	text := strings.ToLower(in.Text)
	for _, t := range st.list {
		if !t.On {
			continue
		}
		switch {
		case t.Kind == "follow" && m.kind == "follow" && countOnce("follow", 0) && cooled(t):
			runs = append(runs, run{t, 1})
		case t.Kind == "share" && m.kind == "share" && countOnce("share", shareAgain) && cooled(t):
			runs = append(runs, run{t, 1})
		case t.Kind == "join" && m.kind == "join" && countOnce("join", 0) && cooled(t):
			runs = append(runs, run{t, 1})
		case t.Kind == "subscribe" && m.kind == "subscribe" && cooled(t):
			runs = append(runs, run{t, 1})
		case t.Kind == "emote" && m.kind == "emote" && countOnce("emote", emoteAgain) && cooled(t):
			runs = append(runs, run{t, 1})
		case t.Kind == "keyword" && m.kind == "chat" && t.Word != "" && strings.Contains(text, t.Word) &&
			viewerOK("kw:"+t.ID, keywordAgain) && cooled(t):
			runs = append(runs, run{t, 1})
		case t.Kind == "like" && m.kind == "like" && in.Count > 0 && t.Every > 0:
			st.taps[t.ID] += min(in.Count, 100_000)
			if n := st.taps[t.ID] / int64(t.Every); n > 0 && cooled(t) {
				st.taps[t.ID] -= n * int64(t.Every)
				runs = append(runs, run{t, int(min(n, maxLikeBurst))})
			}
		case t.Kind == "viewers" && m.kind == "viewers" && t.Every > 0 && in.Viewers >= int64(t.Every) && !st.reached[t.ID]:
			st.reached[t.ID] = true
			runs = append(runs, run{t, 1})
		}
	}
	for _, r := range runs {
		st.lastRun[r.t.ID] = now
	}
	te.mu.Unlock()

	sender := in.Handle
	if sender == "" {
		sender = in.Name
	}
	for _, r := range runs {
		te.fire(m.account, m.user, r.t, sender, r.amount)
	}
}

// send runs one trigger in the game, through the gift queue (and shows on the overlays).
func (te *triggerEngine) send(account int64, user string, t liveTrigger, sender string, amount int) {
	rule := store.Interaction{Action: t.Action, Value: t.Value, Power: t.Power, GiftName: triggerGiftName(t)}
	if t.Kind == "viewers" || t.Kind == "like" {
		sender = "" // the whole live did it, not one viewer
	}
	_, _, _, err := te.api.queueGift(webhookBody{
		game: gameOrDefault(t.game), TrxID: "lt_" + t.ID + "_" + randomHex(6), TikTok: user, Sender: shorten(sender, 40),
		Gift: rule.GiftName, Amount: max(1, amount), preset: &rule,
	}, account, true)
	// errWrongGame: the streamer switched games since the rules were loaded
	if err != nil && !errors.Is(err, errNotInGame) && !errors.Is(err, errWrongGame) {
		log.Printf("interaksi live: %v", err)
	}
}

// ---------------------------------------------------------------- endpoints

// playingGame is the game the account's Roblox player is in now; Blox Vacuum when offline.
func (a *API) playingGame(accountID int64) string {
	link, ok, err := a.store.LinkForAccount(accountID)
	if err != nil || !ok {
		return defaultGameID
	}
	p, online, err := a.store.PresenceFor(link.UserID, a.cfg.PresenceTTL)
	if err != nil || !online {
		return defaultGameID
	}
	return presenceGame(p)
}

func gameOrDefault(id string) string {
	if id == "" {
		return defaultGameID
	}
	return id
}

func (a *API) liveTriggersGet(w http.ResponseWriter, r *http.Request, acc store.Account) {
	g, ok := gameFromQuery(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": a.loadLiveTriggersFor(acc.ID, g.ID)})
}

func (a *API) liveTriggersSave(w http.ResponseWriter, r *http.Request, acc store.Account) {
	g, ok := gameFromQuery(w, r)
	if !ok {
		return
	}
	var in struct {
		Items []liveTrigger `json:"items"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	clean, err := cleanLiveTriggersFor(g, in.Items)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	data, _ := json.Marshal(clean)
	if err := a.store.SetGameLiveTriggers(acc.ID, g.ID, data); err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal menyimpan")
		return
	}
	if a.triggers != nil {
		a.triggers.forget(acc.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": clean})
}

// liveTriggersTest runs one saved rule once in the streamer's game, as if a viewer did it.
func (a *API) liveTriggersTest(w http.ResponseWriter, r *http.Request, acc store.Account) {
	g, ok := gameFromQuery(w, r)
	if !ok {
		return
	}
	var in struct {
		ID string `json:"id"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	var t *liveTrigger
	for _, x := range a.loadLiveTriggersFor(acc.ID, g.ID) {
		if x.ID == in.ID {
			t = &x
			break
		}
	}
	if t == nil {
		writeErr(w, http.StatusNotFound, "simpan dulu interaksinya")
		return
	}
	link, ok, err := a.store.LinkForAccount(acc.ID)
	if err != nil || !ok || link.TikTokUsername == "" {
		writeErr(w, http.StatusBadRequest, "isi dulu username Roblox dan TikTok di Pengaturan")
		return
	}
	rule := store.Interaction{Action: t.Action, Value: t.Value, Power: t.Power, GiftName: triggerGiftName(*t)}
	_, _, _, err = a.queueGift(webhookBody{
		game: g.ID, TrxID: "lt_test_" + randomHex(8), TikTok: strings.ToLower(link.TikTokUsername), Sender: "tes_panel",
		Gift: rule.GiftName, Amount: 1, preset: &rule,
	}, acc.ID, true)
	switch {
	case errors.Is(err, errWrongGame):
		writeErr(w, http.StatusConflict, err.Error())
	case errors.Is(err, errNotInGame):
		writeErr(w, http.StatusConflict, "masuk ke game Roblox dulu supaya tes bisa diterima")
	case err != nil:
		writeErr(w, http.StatusInternalServerError, "gagal mengirim")
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}
