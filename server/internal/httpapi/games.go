package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"bloxvacuum-streamerpanel/internal/store"
)

// Game is one Roblox game the panel can send gifts to.
//
// The list is fixed here. Blox Vacuum runs through the original bridge (MessagingService,
// long-poll, MemoryStore). Every other game has its own routes under /api/game/<id>/ (see
// gameBridge below): its server long-polls for its gifts, which never reach Blox Vacuum.
type Game struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Logo  string `json:"logo,omitempty"` // square image under web/public
	Ready bool   `json:"ready"`
	// FollowsGame: the game's own panel sets values too, so 0 here means "use the game's".
	// The in-game keybinds keep the game's values and still work if the web is down.
	FollowsGame bool         `json:"followsGame"`
	Actions     []GameAction `json:"-"`
}

const defaultGameID = "bloxvacuum"

func sec(def, max int) *ActionParam   { return &ActionParam{def, 1, max, "detik"} }
func times(def, max int) *ActionParam { return &ActionParam{def, 1, max, "kali"} }

// kickPower mirrors Config.KickPower (Normal 3, Min 0.1, Max 15).
var kickPower = &PowerParam{3, 0.1, 15}

// Mount Hihu: mirrors ServerStorage.InteractionSystem.Config.Effects (Id, Duration / Amount,
// ValueLimits Duration 1–120, Amount 1–100, ValueMax per effect). "spin" is the gacha wheel.
var mountHihuActions = []GameAction{
	{"spin", "🎰 Spin Gacha", "roda gacha berputar, efeknya acak sesuai peluang streamer", nil, nil},
	{"jail", "🔒 Jail", "streamer dikurung, gift berikutnya nambah waktu", sec(10, 86400), nil},
	{"jail_cut", "🔓 Unjail", "ngurangin waktu kurungan, cuma saat dikurung", sec(10, 86400), nil},
	{"cp_up", "🪽 +1 CP", "terbang ke checkpoint berikutnya", nil, nil},
	{"cp_down", "⬇️ -1 CP", "terbang balik ke checkpoint sebelumnya", nil, nil},
	{"boom", "💥 Boom", "ledakan di dekat streamer", nil, nil},
	{"freeze", "🧊 Freeze", "streamer membeku", sec(5, 120), nil},
	{"super_jump", "🦘 Super Jump", "lompatan 2,5x lebih tinggi", sec(7, 120), nil},
	{"basecamp", "🌋 Basecamp", "kiamat kecil, streamer tersedot balik ke basecamp", nil, nil},
	{"lucky", "🍀 Lucky", "kartu aman, gak terjadi apa-apa", nil, nil},
	{"summit_up", "⛰️ + Summit", "jumlah summit bertambah", &ActionParam{1, 1, 100, "summit"}, nil},
	{"summit_down", "⛰️ - Summit", "jumlah summit berkurang", &ActionParam{1, 1, 100, "summit"}, nil},
	{"big_head", "🗿 Big Head", "kepala streamer membesar", sec(15, 120), nil},
	{"glitch", "📺 Glitch", "avatar streamer nge-glitch", sec(8, 120), nil},
	{"kick_right", "🦵 Kick Kanan", "ditendang dari kanan", times(1, 20), kickPower},
	{"kick_left", "🦵 Kick Kiri", "ditendang dari kiri", times(1, 20), kickPower},
	{"kick_rand", "🦵 Kick 3-7x", "ditendang berkali-kali dari arah acak", nil, kickPower},
	{"ice_storm", "🌨️ Ice Storm", "badai salju mendorong streamer", sec(7, 120), nil},
	{"blackout", "🌑 Blackout", "layar streamer gelap", sec(5, 120), nil},
	{"rocket", "🚀 Rocket", "roket di kaki meluncurkan streamer", nil, nil},
	{"sea_cam", "🌊 Seasick", "kamera bergoyang seperti ombak", sec(4, 120), nil},
	{"world_flip", "🙃 World Flip", "kamera terbalik", sec(4, 120), nil},
	{"slippery", "⛸️ Slippery", "kaki licin, streamer meluncur", sec(15, 120), nil},
	{"anomaly", "👤 Anomaly", "streamer berubah jadi anomali acak", sec(15, 120), nil},
	{"respawn", "🌀 Respawn", "jurus gagal, streamer respawn di checkpoint", nil, nil},
	{"skinny", "📄 Tipis", "badan streamer jadi setipis kertas", sec(10, 120), nil},
}

var games = []Game{
	{ID: defaultGameID, Name: "Blox Vacuum", Logo: "/games/bloxvacuum.webp", Ready: true, Actions: gameActions},
	{ID: "mounthihu", Name: "Mount Hihu", Logo: "/games/mounthihu.webp", Ready: true, FollowsGame: true, Actions: mountHihuActions},
}

// action finds one of the game's actions.
func (g Game) action(id string) (GameAction, bool) {
	for _, a := range g.Actions {
		if a.ID == id {
			return a, true
		}
	}
	return GameAction{}, false
}

func findGame(id string) (Game, bool) {
	if id == "" {
		id = defaultGameID
	}
	for _, g := range games {
		if g.ID == id {
			return g, true
		}
	}
	return Game{}, false
}

// gameFromQuery reads ?game=; an unknown id answers 404 and returns false.
func gameFromQuery(w http.ResponseWriter, r *http.Request) (Game, bool) {
	g, ok := findGame(r.URL.Query().Get("game"))
	if !ok {
		writeErr(w, http.StatusNotFound, "game tidak dikenal")
	}
	return g, ok
}

// listGames is the game switcher's list. playing is the game the streamer's Roblox account
// is in now, from the latest presence report.
func (a *API) listGames(w http.ResponseWriter, r *http.Request, acc store.Account) {
	playing := ""
	if link, ok, err := a.store.LinkForAccount(acc.ID); err == nil && ok {
		if p, online, err := a.store.PresenceFor(link.UserID, a.cfg.PresenceTTL); err == nil && online {
			playing = presenceGame(p)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"games": games, "playing": playing})
}

func presenceGame(p store.ServerPresence) string {
	if p.GameID == "" {
		return defaultGameID
	}
	return p.GameID
}

// ---------------------------------------------------------------- game bridge (other games)
//
// A game other than Blox Vacuum reports its streamers and collects their gifts here:
//
//	POST   /api/game/<id>/presence              {jobId, userId, username, session}
//	DELETE /api/game/<id>/presence/<jobId>?userId=&session=
//	GET    /api/game/<id>/poll?jobId=           long-poll, answers {route, gifts}
//	POST   /api/game/<id>/ack                   {jobId, trxIds}
//
// session is a fresh id each time a streamer switches the game's interaction ON. Gifts carry
// the session they were queued for, so a gift meant for an earlier login is never played.

const maxSession = 64

func waiterKey(gameID, jobID string) string { return gameID + ":" + jobID }

// bridgeGame checks the bridge key and resolves /api/game/<id>/; Blox Vacuum keeps its old routes.
func (a *API) bridgeGame(w http.ResponseWriter, r *http.Request) (Game, bool) {
	if !a.authorized(r) {
		http.Error(w, "kunci salah", http.StatusUnauthorized)
		return Game{}, false
	}
	g, ok := findGame(r.PathValue("game"))
	if !ok || g.ID == defaultGameID {
		http.Error(w, "game tidak dikenal", http.StatusNotFound)
		return Game{}, false
	}
	return g, true
}

func validJob(id string) bool { return id != "" && len(id) <= 100 }

func (a *API) gameBridgePresence(w http.ResponseWriter, r *http.Request) {
	g, ok := a.bridgeGame(w, r)
	if !ok {
		return
	}
	var in struct {
		JobID    string `json:"jobId"`
		UserID   int64  `json:"userId"`
		Username string `json:"username"`
		Session  string `json:"session"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || !validJob(in.JobID) || in.UserID <= 0 ||
		in.Session == "" || len(in.Session) > maxSession || len(in.Username) > 40 {
		http.Error(w, "isi tidak valid", http.StatusBadRequest)
		return
	}
	err := a.store.UpsertPresence(store.ServerPresence{GameID: g.ID, Session: in.Session, JobID: in.JobID,
		UserID: in.UserID, Username: in.Username, UpdatedAt: time.Now()})
	if err != nil {
		http.Error(w, "gagal mencatat", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "route": "longpoll", "gameId": g.ID, "session": in.Session})
}

func (a *API) gameBridgePresenceGone(w http.ResponseWriter, r *http.Request) {
	g, ok := a.bridgeGame(w, r)
	if !ok {
		return
	}
	userID, _ := strconv.ParseInt(r.URL.Query().Get("userId"), 10, 64)
	session := r.URL.Query().Get("session")
	if userID <= 0 || session == "" || len(session) > maxSession {
		http.Error(w, "isi tidak valid", http.StatusBadRequest)
		return
	}
	if err := a.store.DeletePresenceSession(g.ID, r.PathValue("jobId"), userID, session); err != nil {
		http.Error(w, "gagal menghapus", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) gameBridgePoll(w http.ResponseWriter, r *http.Request) {
	g, ok := a.bridgeGame(w, r)
	if !ok {
		return
	}
	jobID := r.URL.Query().Get("jobId")
	if !validJob(jobID) {
		http.Error(w, "jobId wajib", http.StatusBadRequest)
		return
	}
	since := func() time.Time { return time.Now().Add(-time.Hour) }
	mine, err := a.store.UnackedFor(g.ID, jobID, since(), 50)
	if err == nil && len(mine) == 0 {
		// nothing waiting: hold the request until a gift for this server arrives
		a.bridge.Wait(r.Context(), waiterKey(g.ID, jobID), a.cfg.LongPollHold)
		mine, err = a.store.UnackedFor(g.ID, jobID, since(), 50)
	}
	if err != nil {
		http.Error(w, "gagal membaca", http.StatusInternalServerError)
		return
	}
	// Only gameplay fields cross the bridge, never viewer or account metadata.
	type delivery struct {
		TrxID   string
		UserID  int64
		Action  string
		Value   int
		Power   float64
		Amount  int
		Session string
	}
	out := make([]delivery, 0, len(mine))
	for _, gift := range mine {
		out = append(out, delivery{gift.TrxID, gift.UserID, gift.Action, gift.Value, gift.Power, gift.Amount, gift.Session})
	}
	writeJSON(w, http.StatusOK, map[string]any{"route": "longpoll", "gifts": out})
}

func (a *API) gameBridgeAck(w http.ResponseWriter, r *http.Request) {
	g, ok := a.bridgeGame(w, r)
	if !ok {
		return
	}
	var in struct {
		JobID  string   `json:"jobId"`
		TrxIDs []string `json:"trxIds"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || !validJob(in.JobID) {
		http.Error(w, "isi tidak valid", http.StatusBadRequest)
		return
	}
	if len(in.TrxIDs) > 200 {
		in.TrxIDs = in.TrxIDs[:200]
	}
	n, err := a.store.AckFor(g.ID, in.JobID, in.TrxIDs)
	if err != nil {
		http.Error(w, "gagal", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "acked": n})
}
