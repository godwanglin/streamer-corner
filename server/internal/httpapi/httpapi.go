// Package httpapi exposes the bridge: the TikTok webhook, the game-server
// endpoints, and the streamer dashboard API.
package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"bloxvacuum-streamerpanel/internal/auth"
	"bloxvacuum-streamerpanel/internal/bridge"
	"bloxvacuum-streamerpanel/internal/config"
	"bloxvacuum-streamerpanel/internal/overlay"
	"bloxvacuum-streamerpanel/internal/store"
)

type API struct {
	cfg      config.Config
	store    *store.Store
	bridge   *bridge.Bridge
	hub      *overlay.Hub   // live events for the streamers' overlay pages
	states   sync.Map       // account id -> last reported game state (wins, target, jail)
	ably     *sociabuzzAbly // Sociabuzz media shares, listened to per account
	live     *liveHub       // TikTok LIVE comments, gifts and likes for the panel
	comments *commentReader // picks comments to read aloud on the overlays
	music    *musicBox      // song requests from the live chat
	triggers *triggerEngine // follows, shares, taps, ... run game actions
	// ElevenLabs refused the key until this time (unix nanos); comments use the free voice meanwhile
	elevenDownUntil atomic.Int64
	mux             *http.ServeMux

	wardenSync    sync.Mutex
	loginLimit    *auth.Limiter // per IP and per username
	registerLimit *auth.Limiter // per IP
	testLimit     *auth.Limiter // streamer test gifts, per account
	ttsLimit      *auth.Limiter // Fish Audio voice generations, per account
	searchLimit   *auth.Limiter // voice library searches, per account
}

func New(cfg config.Config, s *store.Store, b *bridge.Bridge) *API {
	a := &API{
		cfg: cfg, store: s, bridge: b, hub: overlay.NewHub(), live: newLiveHub(), mux: http.NewServeMux(),
		loginLimit:    auth.NewLimiter(10, 15*time.Minute),
		registerLimit: auth.NewLimiter(10, time.Hour),
		testLimit:     auth.NewLimiter(30, time.Minute),
		ttsLimit:      auth.NewLimiter(30, time.Minute),
		searchLimit:   auth.NewLimiter(60, time.Minute),
	}
	go a.ttsJanitor()
	a.startGiftForwarding()
	a.startLiveTriggers()
	a.startLiveLog()
	a.startMusic()
	a.startCommentTTS()
	a.ably = a.ablyWatcher()
	a.routes()
	if channels, err := s.SociabuzzChannels(); err != nil {
		log.Printf("ably: %v", err)
	} else {
		for id, channel := range channels {
			a.ably.watch(id, channel)
		}
	}
	return a
}

func (a *API) Handler() http.Handler { return a.withCORS(a.mux) }

func (a *API) routes() {
	a.mux.HandleFunc("POST /api/webhook/tiktok", a.webhook)
	a.mux.HandleFunc("POST /api/game/presence", a.presence)
	a.mux.HandleFunc("DELETE /api/game/presence/{jobId}", a.presenceGone)
	a.mux.HandleFunc("GET /api/game/poll", a.poll)
	a.mux.HandleFunc("POST /api/game/ack", a.ack)
	a.mux.HandleFunc("POST /api/game/state", a.gameState)
	a.mux.HandleFunc("POST /api/game/{game}/presence", a.gameBridgePresence)
	a.mux.HandleFunc("DELETE /api/game/{game}/presence/{jobId}", a.gameBridgePresenceGone)
	a.mux.HandleFunc("GET /api/game/{game}/poll", a.gameBridgePoll)
	a.mux.HandleFunc("POST /api/game/{game}/ack", a.gameBridgeAck)
	a.mux.HandleFunc("POST /api/webhook/saweria", a.saweriaWebhook)
	a.mux.HandleFunc("POST /api/webhook/sociabuzz/{token}", a.sociabuzzWebhook)

	a.mux.HandleFunc("POST /api/auth/discord", a.discordLogin)
	a.mux.HandleFunc("POST /api/auth/register", a.register)
	a.mux.HandleFunc("POST /api/auth/login", a.login)
	a.mux.HandleFunc("POST /api/auth/logout", a.logout)
	a.mux.HandleFunc("GET /api/auth/me", a.requireAccount(a.me))

	a.mux.HandleFunc("GET /api/catalog", a.requireAccount(a.catalog))
	a.mux.HandleFunc("GET /api/games", a.requireAccount(a.listGames))
	a.mux.HandleFunc("GET /api/streamer/settings", a.requireAccount(a.streamerSettings))
	a.mux.HandleFunc("PUT /api/streamer/settings", a.requireAccount(a.saveStreamerSettings))
	a.mux.HandleFunc("PUT /api/streamer/settings/donations", a.requireAccount(a.saveDonationSettings))
	a.mux.HandleFunc("GET /api/streamer/interactions", a.requireAccount(a.interactions))
	a.mux.HandleFunc("GET /api/streamer/live-triggers", a.requireAccount(a.liveTriggersGet))
	a.mux.HandleFunc("PUT /api/streamer/live-triggers", a.requireAccount(a.liveTriggersSave))
	a.mux.HandleFunc("POST /api/streamer/live-triggers/test", a.requireAccount(a.liveTriggersTest))
	a.mux.HandleFunc("PUT /api/streamer/interactions", a.requireAccount(a.saveInteractions))
	a.mux.HandleFunc("POST /api/streamer/test-gift", a.requireAccount(a.streamerTestGift))
	a.mux.HandleFunc("GET /api/streamer/status", a.requireAccount(a.streamerStatus))
	a.mux.HandleFunc("GET /api/streamer/live", a.requireAccount(a.streamerLive))
	a.mux.HandleFunc("GET /api/streamer/tts/comments", a.requireAccount(a.commentTTSGet))
	a.mux.HandleFunc("PUT /api/streamer/tts/comments", a.requireAccount(a.commentTTSSave))
	a.mux.HandleFunc("POST /api/streamer/tts/comments/test", a.requireAccount(a.commentTTSTest))
	a.mux.HandleFunc("GET /api/streamer/tts/comments/poll", a.requireAccount(a.commentTTSPoll))
	a.mux.HandleFunc("GET /api/streamer/music", a.requireAccount(a.musicGet))
	a.mux.HandleFunc("PUT /api/streamer/music", a.requireAccount(a.musicSave))
	a.mux.HandleFunc("POST /api/streamer/music/control", a.requireAccount(a.musicControl))
	a.mux.HandleFunc("POST /api/streamer/music/request", a.requireAccount(a.musicRequest))
	a.mux.HandleFunc("POST /api/streamer/music/event", a.requireAccount(a.musicPlayerEvent))

	a.mux.HandleFunc("GET /api/streamer/overlays", a.requireAccount(a.listOverlays))
	a.mux.HandleFunc("POST /api/streamer/overlays", a.requireAccount(a.createOverlay))
	a.mux.HandleFunc("GET /api/streamer/gift-list", a.requireAccount(a.streamerGiftList))
	a.mux.HandleFunc("GET /api/streamer/overlays/{id}", a.requireAccount(a.getOverlay))
	a.mux.HandleFunc("PUT /api/streamer/overlays/{id}", a.requireAccount(a.saveOverlay))
	a.mux.HandleFunc("DELETE /api/streamer/overlays/{id}", a.requireAccount(a.deleteOverlay))
	a.mux.HandleFunc("POST /api/streamer/overlays/{id}/token", a.requireAccount(a.rotateOverlayToken))
	a.mux.HandleFunc("POST /api/streamer/overlays/{id}/test", a.requireAccount(a.testOverlay))
	a.mux.HandleFunc("GET /api/streamer/assets", a.requireAccount(a.listAssets))
	a.mux.HandleFunc("POST /api/streamer/assets", a.requireAccount(a.uploadAsset))
	a.mux.HandleFunc("DELETE /api/streamer/assets/{id}", a.requireAccount(a.deleteAsset))
	a.mux.HandleFunc("GET /api/streamer/donation-styles", a.requireAccount(a.donationStyles))
	a.mux.HandleFunc("PUT /api/streamer/donation-styles", a.requireAccount(a.saveDonationStyles))
	a.mux.HandleFunc("POST /api/streamer/donation-styles/test", a.requireAccount(a.testDonation))
	a.mux.HandleFunc("GET /api/streamer/tts", a.requireAccount(a.ttsSettingsGet))
	a.mux.HandleFunc("PUT /api/streamer/tts", a.requireAccount(a.ttsSettingsSave))
	a.mux.HandleFunc("GET /api/streamer/tts/voices", a.requireAccount(a.ttsVoices))
	a.mux.HandleFunc("POST /api/streamer/tts/preview", a.requireAccount(a.ttsPreview))

	// public: what TikTok LIVE Studio / OBS loads (the token in the URL is the key)
	a.mux.HandleFunc("GET /api/overlay/{token}", a.publicOverlay)
	a.mux.HandleFunc("GET /api/overlay/{token}/poll", a.overlayPoll)
	a.mux.HandleFunc("POST /api/overlay/{token}/music", a.overlayMusicEvent)
	a.mux.HandleFunc("GET /api/overlay-assets/{id}", a.serveAsset)
	a.mux.HandleFunc("GET /api/tts/{id}", a.serveTTS)

	// admin only: every server, every gift, every link
	a.mux.HandleFunc("GET /api/dashboard", a.requireAdmin(a.dashboard))
	a.mux.HandleFunc("GET /api/gifts", a.requireAdmin(a.gifts))
	a.mux.HandleFunc("GET /api/links", a.requireAdmin(a.links))
	a.mux.HandleFunc("POST /api/links", a.requireAdmin(a.saveLink))
	a.mux.HandleFunc("DELETE /api/links/{userId}", a.requireAdmin(a.deleteLink))
	a.mux.HandleFunc("POST /api/test-gift", a.requireAdmin(a.testGift))
	a.mux.HandleFunc("GET /api/admin/live-logs", a.requireAdmin(a.adminLiveLogs))
}

func (a *API) withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/warden/") {
			http.NotFound(w, r)
			return
		}
		limit := int64(1 << 16)
		switch {
		case r.URL.Path == "/api/streamer/assets":
			limit = maxAssetBytes + 1<<16 // one image plus the form around it
		case strings.HasPrefix(r.URL.Path, "/api/streamer/overlays"):
			limit = 1 << 18 // a layout with many items
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		origin := "*"
		if a.cfg.AllowedOrigin != "" {
			origin = a.cfg.AllowedOrigin
		}
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Access-Control-Allow-Headers", "content-type, x-bridge-key, x-tiktok-signature")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *API) authorized(r *http.Request) bool {
	return hmac.Equal([]byte(r.Header.Get("X-Bridge-Key")), []byte(a.cfg.BridgeKey))
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

// --- TikTok webhook -------------------------------------------------------

type webhookBody struct {
	TrxID    string `json:"trxId"`
	UserID   int64  `json:"userId"`
	Username string `json:"username"` // Roblox account the gift is for
	TikTok   string `json:"tiktok"`   // streamer's TikTok account, resolved through the links table
	Sender   string `json:"sender"`   // TikTok viewer who sent the gift
	GiftID   int64  `json:"giftId"`   // TikTok gift id when the source knows it
	Gift     string `json:"gift"`
	Coins    int    `json:"coins"`
	Amount   int    `json:"amount"`
	// set by a live trigger (follow, share, ...): its own action instead of a gift rule
	preset *store.Interaction
	// set by the panel test button: the game the streamer picked; anything else is refused
	game string
}

func (a *API) webhook(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<16))
	if err != nil {
		http.Error(w, "body tidak terbaca", http.StatusBadRequest)
		return
	}
	secret := a.cfg.TikTokClientSecret
	if secret == "" {
		// without a secret anyone could post gifts for any streamer
		http.Error(w, "webhook TikTok belum dikonfigurasi", http.StatusServiceUnavailable)
		return
	}
	{
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write(body)
		want := hex.EncodeToString(mac.Sum(nil))
		got := strings.TrimPrefix(r.Header.Get("X-Tiktok-Signature"), "sha256=")
		if !hmac.Equal([]byte(want), []byte(got)) {
			http.Error(w, "tanda tangan salah", http.StatusUnauthorized)
			return
		}
	}
	var in webhookBody
	if err := json.Unmarshal(body, &in); err != nil || in.Gift == "" {
		http.Error(w, "isi tidak valid", http.StatusBadRequest)
		return
	}
	if in.Amount <= 0 {
		in.Amount = 1
	}
	a.acceptGift(w, in, 0)
}

// acceptGift records a gift once, resolves the streamer's own gift -> action rule, and
// points it at the server the streamer is on. accountID is known for panel test gifts;
// for TikTok gifts it comes from the streamer's linked TikTok account.
func (a *API) acceptGift(w http.ResponseWriter, in webhookBody, accountID int64) {
	trxID, jobID, fresh, err := a.queueGift(in, accountID, false)
	if errors.Is(err, errNotInGame) || errors.Is(err, errWrongGame) || errors.Is(err, errNoRule) {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		http.Error(w, "gagal mencatat", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "trxId": trxID, "duplicate": !fresh, "jobId": jobID})
}

// errNotInGame: the gift was not queued because the streamer is in no game server.
var errNotInGame = errors.New("streamer tidak sedang di server game")

// Panel tests only: the streamer is in another game, or the gift has no rule for this game.
var (
	errWrongGame = errors.New("akun Roblox sedang di game lain, buka game yang dipilih dulu")
	errNoRule    = errors.New("gift ini belum diatur untuk game ini")
)

// queueGift records a gift once and hands it to the dispatcher. With onlyInGame it is
// dropped (errNotInGame) when the streamer's Roblox account is in no game server, so gifts
// from a live nobody plays along with do not pile up in the queue.
func (a *API) queueGift(in webhookBody, accountID int64, onlyInGame bool) (trxID, jobID string, fresh bool, err error) {
	// one gift message never stacks past these, whatever the source says
	in.Amount = clamp(in.Amount, 1, 10_000)
	in.Coins = clamp(in.Coins, 0, 1_000_000)
	trxID = in.TrxID
	if trxID == "" {
		trxID = autoTrxID(in)
	}
	if in.UserID == 0 && in.TikTok != "" {
		if link, ok, err := a.store.FindLink(strings.ToLower(in.TikTok)); err == nil && ok {
			in.UserID = link.UserID
			in.Username = link.Username
			if accountID == 0 {
				accountID = link.AccountID
			}
		}
	}
	// The game the streamer plays now decides the rule table and the route.
	gameID, session := defaultGameID, ""
	if servers, err := a.store.FreshPresence(a.cfg.PresenceTTL); err == nil {
		for _, p := range servers {
			if in.UserID != 0 && p.UserID == in.UserID || in.UserID == 0 && in.Username != "" && strings.EqualFold(p.Username, in.Username) {
				jobID, gameID, session = p.JobID, presenceGame(p), p.Session
				if in.UserID == 0 {
					in.UserID = p.UserID
				}
				break
			}
		}
	}
	if (onlyInGame || in.game != "") && jobID == "" {
		return trxID, "", false, errNotInGame
	}
	if in.game != "" && in.game != gameID {
		return trxID, jobID, false, errWrongGame
	}
	if accountID == 0 && in.UserID != 0 {
		accountID, _ = a.store.AccountForUser(in.UserID)
	}
	var rule store.Interaction
	if gameID != defaultGameID {
		// Other games: only the streamer's own rules for that game, and only to the server the
		// streamer is on. A live trigger runs only when it was saved for this same game.
		if accountID == 0 || jobID == "" || in.preset != nil && in.game != gameID {
			return trxID, jobID, false, nil
		}
		found := in.preset != nil
		if found {
			rule = *in.preset
		} else if rule, found, err = a.store.GameRuleFor(accountID, gameID, in.GiftID, in.Gift); err != nil {
			log.Printf("rule lookup: %v", err)
			return trxID, jobID, false, err
		}
		if !found {
			if in.game != "" {
				return trxID, jobID, false, errNoRule
			}
			return trxID, jobID, false, nil
		}
	} else if accountID != 0 {
		if in.preset != nil {
			rule = *in.preset
		} else if rule, _, err = a.store.RuleFor(accountID, in.GiftID, in.Gift); err != nil {
			log.Printf("rule lookup: %v", err)
		}
	}
	fresh, err = a.store.InsertGift(store.Gift{
		TrxID: trxID, UserID: in.UserID, Username: in.Username, Sender: in.Sender,
		GiftName: in.Gift, Action: rule.Action, Value: rule.Value, Coins: in.Coins, Amount: in.Amount,
		GameID: gameID, Power: rule.Power, Session: session,
		JobID: jobID, ReceivedAt: time.Now(),
	})
	if err != nil {
		log.Printf("insert gift: %v", err)
		return trxID, jobID, false, err
	}
	if fresh {
		if gameID == defaultGameID {
			a.bridge.Kick() // the dispatcher batches it with any gifts right behind it
		} else {
			a.bridge.NotifyJobs([]string{waiterKey(gameID, jobID)}) // wake that server's long-poll
		}
		a.hub.Publish(accountID, giftEvent(gameID, trxID, in.GiftID, in.Gift, in.Sender, in.Coins, in.Amount, rule))
	}
	return trxID, jobID, fresh, nil
}

func autoTrxID(in webhookBody) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{
		strconv.FormatInt(in.UserID, 10), in.Username, in.Sender, in.Gift,
		strconv.Itoa(in.Coins), strconv.Itoa(in.Amount),
		// nanoseconds + randomness: two identical gifts in the same second are two gifts
		strconv.FormatInt(time.Now().UnixNano(), 10), randomHex(4),
	}, "|")))
	return "auto_" + hex.EncodeToString(sum[:12])
}

// --- game servers ---------------------------------------------------------

type presenceBody struct {
	JobID    string `json:"jobId"`
	UserID   int64  `json:"userId"`
	Username string `json:"username"`
}

func (a *API) presence(w http.ResponseWriter, r *http.Request) {
	if !a.authorized(r) {
		http.Error(w, "kunci salah", http.StatusUnauthorized)
		return
	}
	var in presenceBody
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.JobID == "" || in.UserID == 0 {
		http.Error(w, "isi tidak valid", http.StatusBadRequest)
		return
	}
	if err := a.store.UpsertPresence(store.ServerPresence{JobID: in.JobID, UserID: in.UserID, Username: in.Username, UpdatedAt: time.Now()}); err != nil {
		http.Error(w, "gagal mencatat", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "route": a.bridge.Route()})
}

func (a *API) presenceGone(w http.ResponseWriter, r *http.Request) {
	if !a.authorized(r) {
		http.Error(w, "kunci salah", http.StatusUnauthorized)
		return
	}
	// ?userId= removes one player who left; without it the whole server is gone.
	userID, _ := strconv.ParseInt(r.URL.Query().Get("userId"), 10, 64)
	if err := a.store.DeletePresence(r.PathValue("jobId"), userID); err != nil {
		http.Error(w, "gagal menghapus", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) poll(w http.ResponseWriter, r *http.Request) {
	if !a.authorized(r) {
		http.Error(w, "kunci salah", http.StatusUnauthorized)
		return
	}
	jobID := r.URL.Query().Get("jobId")
	if jobID == "" {
		http.Error(w, "jobId wajib", http.StatusBadRequest)
		return
	}
	// Long-poll only while MessagingService is cooling down; otherwise answer at once.
	if a.bridge.Route() == "longpoll" {
		a.bridge.Wait(r.Context(), jobID, a.cfg.LongPollHold)
	}
	mine, err := a.store.Unacked(jobID, time.Now().Add(-time.Hour), 50)
	if err != nil {
		http.Error(w, "gagal membaca", http.StatusInternalServerError)
		return
	}
	if mine == nil {
		mine = []store.Gift{}
	}
	for i := range mine {
		mine[i].Sender = ""
	}
	writeJSON(w, http.StatusOK, map[string]any{"route": a.bridge.Route(), "gifts": mine})
}

// gameState receives the streamer's challenge and jail numbers from the game server and
// forwards them to that streamer's open overlay pages. It only remembers the last report,
// so a page that just opened can ask for it instead of waiting for the next change.
func (a *API) gameState(w http.ResponseWriter, r *http.Request) {
	if !a.authorized(r) {
		http.Error(w, "kunci salah", http.StatusUnauthorized)
		return
	}
	var in struct {
		UserID    int64 `json:"userId"`
		Wins      int   `json:"wins"`
		WinTarget int   `json:"winTarget"`
		JailEnds  int64 `json:"jailEnds"` // unix ms the cage opens; 0 = not jailed
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.UserID == 0 {
		http.Error(w, "isi tidak valid", http.StatusBadRequest)
		return
	}
	in.Wins = clamp(in.Wins, -1_000_000, 1_000_000) // WIN may go negative
	in.WinTarget = clamp(in.WinTarget, 1, 1_000_000)
	if in.JailEnds < 0 || in.JailEnds > time.Now().Add(48*time.Hour).UnixMilli() {
		in.JailEnds = 0
	}
	accountID, err := a.store.AccountForUser(in.UserID)
	if err != nil {
		log.Printf("akun untuk user %d: %v", in.UserID, err)
		http.Error(w, "gagal", http.StatusInternalServerError)
		return
	}
	if accountID == 0 {
		w.WriteHeader(http.StatusNoContent) // the player has no panel account; nothing to show
		return
	}
	data := map[string]any{"wins": in.Wins, "target": in.WinTarget, "jailEnds": in.JailEnds}
	a.states.Store(accountID, data)
	a.hub.Publish(accountID, overlay.Event{Type: "state", Data: data})
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) ack(w http.ResponseWriter, r *http.Request) {
	if !a.authorized(r) {
		http.Error(w, "kunci salah", http.StatusUnauthorized)
		return
	}
	var in struct {
		TrxIDs []string `json:"trxIds"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		http.Error(w, "isi tidak valid", http.StatusBadRequest)
		return
	}
	if len(in.TrxIDs) > 200 {
		in.TrxIDs = in.TrxIDs[:200] // the game acks in small batches; anything left is acked next poll
	}
	n, err := a.store.Ack(in.TrxIDs)
	if err != nil {
		http.Error(w, "gagal", http.StatusInternalServerError)
		return
	}
	for _, id := range in.TrxIDs {
		a.bridge.Forget(id) // its retry counter is no longer needed
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "acked": n})
}

// --- dashboard ------------------------------------------------------------

func (a *API) dashboard(w http.ResponseWriter, r *http.Request) {
	servers, err := a.store.FreshPresence(a.cfg.PresenceTTL)
	if err != nil {
		http.Error(w, "gagal", http.StatusInternalServerError)
		return
	}
	if servers == nil {
		servers = []store.ServerPresence{}
	}
	_ = a.store.PrunePresence(a.cfg.PresenceTTL)
	lastHour, _ := a.store.CountSince(time.Now().Add(-time.Hour))
	writeJSON(w, http.StatusOK, map[string]any{
		"route":            a.bridge.Route(),
		"messagingReady":   a.cfg.RobloxAPIKey != "" && a.cfg.UniverseID != "",
		"universeId":       a.cfg.UniverseID,
		"tiktokConfigured": a.cfg.TikTokClientSecret != "",
		"servers":          servers,
		"giftsLastHour":    lastHour,
	})
}

func (a *API) gifts(w http.ResponseWriter, r *http.Request) {
	gifts, err := a.store.Recent(100)
	if err != nil {
		http.Error(w, "gagal", http.StatusInternalServerError)
		return
	}
	if gifts == nil {
		gifts = []store.Gift{}
	}
	writeJSON(w, http.StatusOK, gifts)
}

func (a *API) links(w http.ResponseWriter, r *http.Request) {
	links, err := a.store.Links()
	if err != nil {
		http.Error(w, "gagal", http.StatusInternalServerError)
		return
	}
	if links == nil {
		links = []store.Link{}
	}
	writeJSON(w, http.StatusOK, links)
}

func (a *API) saveLink(w http.ResponseWriter, r *http.Request) {
	var in struct {
		UserID   int64  `json:"userId"`
		Username string `json:"username"`
		TikTok   string `json:"tiktok"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.UserID == 0 || in.Username == "" || in.TikTok == "" {
		http.Error(w, "userId, username, dan tiktok wajib", http.StatusBadRequest)
		return
	}
	err := a.store.UpsertLink(store.Link{
		UserID: in.UserID, Username: in.Username,
		TikTokUsername: strings.ToLower(strings.TrimPrefix(strings.TrimSpace(in.TikTok), "@")),
		UpdatedAt:      time.Now(),
	})
	if err != nil {
		http.Error(w, "gagal menyimpan (akun TikTok mungkin sudah terpakai)", http.StatusConflict)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *API) deleteLink(w http.ResponseWriter, r *http.Request) {
	userID, err := strconv.ParseInt(r.PathValue("userId"), 10, 64)
	if err != nil {
		http.Error(w, "userId salah", http.StatusBadRequest)
		return
	}
	if err := a.store.DeleteLink(userID); err != nil {
		http.Error(w, "gagal", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) testGift(w http.ResponseWriter, r *http.Request) {
	var in webhookBody
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Gift == "" {
		http.Error(w, "gift wajib", http.StatusBadRequest)
		return
	}
	if in.Username == "" {
		in.Username = "Tester"
	}
	in.TrxID = ""
	a.acceptGift(w, in, 0)
}
