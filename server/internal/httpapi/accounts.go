package httpapi

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"regexp"
	"strings"
	"time"

	"bloxvacuum-streamerpanel/internal/auth"
	"bloxvacuum-streamerpanel/internal/overlay"
	"bloxvacuum-streamerpanel/internal/store"
)

const sessionCookie = "bv_session"

var (
	reAccountName = regexp.MustCompile(`^[A-Za-z0-9_]{3,24}$`)
	reRobloxName  = regexp.MustCompile(`^[A-Za-z0-9_]{3,20}$`)
	reTikTokName  = regexp.MustCompile(`^[A-Za-z0-9._]{2,24}$`)
	reChannel     = regexp.MustCompile(`^[0-9]{1,20}$`)
)

// GameAction is one effect the game can run (mirrors Config.Gifts in Roblox).
type GameAction struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Detail string `json:"detail"`
	// Param is the one number the streamer may set for this action; nil = nothing to set.
	Param *ActionParam `json:"param,omitempty"`
	// Power is a second, decimal setting (kick strength in Mount Hihu); nil = none.
	Power *PowerParam `json:"power,omitempty"`
}

// PowerParam is a decimal strength with one digit after the point. 0 sent = the game's own.
type PowerParam struct {
	Default float64 `json:"default"`
	Min     float64 `json:"min"`
	Max     float64 `json:"max"`
}

// ActionParam is a per-gift amount: dirt for Kotoran, seconds for Bantuan Maskot.
// The game clamps to the same range (DirtService), so a bad value can't get through.
type ActionParam struct {
	Default int    `json:"default"`
	Min     int    `json:"min"`
	Max     int    `json:"max"`
	Unit    string `json:"unit"`
}

// Keep in sync with ReplicatedStorage.BloxVacuum.Config.Gifts.
var gameActions = []GameAction{
	{"Kotoran", "💩 Kotoran", "kotoran muncul di sekitar streamer", &ActionParam{5000, 100, 1_000_000, "kotoran"}, nil},
	{"Helper", "🦸 Bantuan Maskot", "maskot ikut bersihin", &ActionParam{5, 1, 300, "detik"}, nil},
	{"Boost2", "⚡ Boost x2", "vacuum 2x lebih kuat selama 30 dtk", nil, nil},
	{"Boost3", "🔥 Boost x3", "vacuum 3x lebih kuat selama 30 dtk", nil, nil},
	{"WinAdd", "🏆 Tambah Win", "WIN naik, contoh 8/10 jadi 9/10", &ActionParam{1, 1, 100, "win"}, nil},
	{"WinRemove", "💔 Kurangi Win", "WIN turun, bisa sampai minus", &ActionParam{1, 1, 100, "win"}, nil},
	{"Jail", "🔒 Kurung Maskot", "maskot streamer dikurung, gift berikutnya langsung nambah waktu", &ActionParam{5, 1, 86400, "detik"}, nil},
	{"Unjail", "🔓 Buka Kurung", "ngurangin waktu kurungan", &ActionParam{5, 1, 86400, "detik"}, nil},
	{"Flood", "🌊 Banjir Bersih", "banjir dari streamer membersihkan kotoran", &ActionParam{100000, 50000, 1000000, "kotoran"}, nil},
	{"ResetDirt", "♻️ Reset Kotoran", "kotoran balik penuh 5 juta dan WIN dikurangi, contoh 4/10 jadi 3/10", &ActionParam{1, 1, 100, "win"}, nil},
}

func findAction(id string) (GameAction, bool) {
	for _, a := range gameActions {
		if a.ID == id {
			return a, true
		}
	}
	return GameAction{}, false
}

func validAction(id string) bool {
	for _, a := range gameActions {
		if a.ID == id {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------- helpers

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	// cloudflared (running on this machine) puts the visitor's address here. Only a local
	// connection is trusted with it: from anywhere else the header could be made up to dodge
	// the login limits.
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" && len(cf) <= 45 {
			return cf
		}
	}
	return host
}

func isHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

// decodeJSON reads a JSON body and refuses other content types. Browsers cannot send a
// cross-site application/json POST without a CORS preflight, which, together with the
// SameSite=Lax cookie, keeps the cookie-authenticated endpoints safe from CSRF.
func decodeJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeErr(w, http.StatusUnsupportedMediaType, "kirim sebagai JSON")
		return false
	}
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		writeErr(w, http.StatusBadRequest, "isi tidak valid")
		return false
	}
	return true
}

func writeErr(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{"message": message})
}

func (a *API) setSession(w http.ResponseWriter, r *http.Request, accountID int64) error {
	token, hash, err := auth.NewToken()
	if err != nil {
		return err
	}
	expires := time.Now().Add(a.cfg.SessionTTL)
	if err := a.store.CreateSession(hash, accountID, expires); err != nil {
		return err
	}
	setSessionCookie(w, r, token, expires)
	return nil
}
func setSessionCookie(w http.ResponseWriter, r *http.Request, token string, expires time.Time) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: token, Path: "/", Expires: expires,
		HttpOnly: true, Secure: isHTTPS(r), SameSite: http.SameSiteLaxMode,
	})
}

func (a *API) currentAccount(r *http.Request) (store.Account, bool) {
	c, err := r.Cookie(sessionCookie)
	if err != nil || len(c.Value) != 64 {
		return store.Account{}, false
	}
	acc, err := a.store.SessionAccount(auth.HashToken(c.Value))
	if err != nil {
		if !errors.Is(err, store.ErrNotFound) {
			log.Printf("session: %v", err)
		}
		return store.Account{}, false
	}
	return acc, true
}

type accountHandler func(w http.ResponseWriter, r *http.Request, acc store.Account)

func (a *API) requireAccount(h accountHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		acc, ok := a.currentAccount(r)
		if !ok {
			writeErr(w, http.StatusUnauthorized, "silakan login dulu")
			return
		}
		h(w, r, acc)
	}
}

func (a *API) requireAdmin(h http.HandlerFunc) http.HandlerFunc {
	return a.requireAccount(func(w http.ResponseWriter, r *http.Request, acc store.Account) {
		if acc.Role != "admin" {
			writeErr(w, http.StatusForbidden, "khusus admin")
			return
		}
		h(w, r)
	})
}

func accountJSON(acc store.Account) map[string]any {
	return map[string]any{"id": acc.ID, "username": acc.Username, "role": acc.Role}
}

// ---------------------------------------------------------------- auth endpoints

type credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Code     string `json:"code"`
}

func (a *API) register(w http.ResponseWriter, r *http.Request) {
	if !a.registerLimit.Allow(clientIP(r)) {
		writeErr(w, http.StatusTooManyRequests, "terlalu banyak percobaan, coba lagi nanti")
		return
	}
	var in credentials
	if !decodeJSON(w, r, &in) {
		return
	}
	if a.cfg.RegisterCode == "" {
		writeErr(w, http.StatusForbidden, "pendaftaran ditutup")
		return
	}
	if subtle.ConstantTimeCompare([]byte(in.Code), []byte(a.cfg.RegisterCode)) != 1 {
		writeErr(w, http.StatusForbidden, "kode undangan salah")
		return
	}
	if !reAccountName.MatchString(in.Username) {
		writeErr(w, http.StatusBadRequest, "username 3-24 karakter: huruf, angka, atau _")
		return
	}
	if len(in.Password) < 8 || len(in.Password) > 72 {
		writeErr(w, http.StatusBadRequest, "password minimal 8 karakter (maks 72)")
		return
	}
	hash, err := auth.HashPassword(in.Password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal")
		return
	}
	acc, err := a.store.CreateAccount(in.Username, hash)
	if errors.Is(err, store.ErrTaken) {
		writeErr(w, http.StatusConflict, "username sudah dipakai")
		return
	}
	if err != nil {
		log.Printf("create account: %v", err)
		writeErr(w, http.StatusInternalServerError, "gagal")
		return
	}
	if err := a.setSession(w, r, acc.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal")
		return
	}
	writeJSON(w, http.StatusOK, accountJSON(acc))
}

func (a *API) login(w http.ResponseWriter, r *http.Request) {
	var in credentials
	if !decodeJSON(w, r, &in) {
		return
	}
	if len(in.Username) > 64 {
		in.Username = in.Username[:64] // keeps limiter keys short; no real account name is longer
	}
	userKey := "u:" + strings.ToLower(in.Username)
	if !a.loginLimit.Allow("ip:"+clientIP(r)) || !a.loginLimit.Allow(userKey) {
		writeErr(w, http.StatusTooManyRequests, "terlalu banyak percobaan, tunggu 15 menit")
		return
	}
	acc, hash, err := a.store.AccountForLogin(in.Username)
	if err != nil {
		auth.BurnTime(in.Password)
		writeErr(w, http.StatusUnauthorized, "username atau password salah")
		return
	}
	if !auth.CheckPassword(hash, in.Password) {
		writeErr(w, http.StatusUnauthorized, "username atau password salah")
		return
	}
	a.loginLimit.Reset(userKey)
	if err := a.setSession(w, r, acc.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal")
		return
	}
	writeJSON(w, http.StatusOK, accountJSON(acc))
}

func (a *API) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookie); err == nil {
		_ = a.store.DeleteSession(auth.HashToken(c.Value))
	}
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: isHTTPS(r), SameSite: http.SameSiteLaxMode})
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) me(w http.ResponseWriter, r *http.Request, acc store.Account) {
	writeJSON(w, http.StatusOK, accountJSON(acc))
}

// ---------------------------------------------------------------- streamer settings

func (a *API) catalog(w http.ResponseWriter, r *http.Request, _ store.Account) {
	g, ok := gameFromQuery(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"game": g.ID, "actions": g.Actions, "followsGame": g.FollowsGame})
}

func (a *API) streamerSettings(w http.ResponseWriter, r *http.Request, acc store.Account) {
	link, ok, err := a.store.LinkForAccount(acc.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal membaca")
		return
	}
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{"robloxUsername": "", "robloxUserId": 0, "tiktokUsername": "", "saweria": false})
		return
	}
	view, err := a.settingsView(acc.ID, link)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal membaca")
		return
	}
	writeJSON(w, http.StatusOK, view)
}

// maskKey shows only the first and last 4 characters, so the stream key never sits whole on
// screen (the settings page is often open during a stream).
func maskKey(key string) string {
	if key == "" {
		return ""
	}
	if len(key) <= 8 {
		return "••••"
	}
	return key[:4] + "••••" + key[len(key)-4:]
}

// settingsView is the settings payload for a linked account. The Saweria key is only ever
// returned masked.
func (a *API) settingsView(accountID int64, link store.Link) (map[string]any, error) {
	key, err := a.store.SaweriaKey(accountID)
	if err != nil {
		return nil, err
	}
	sbToken, _, err := a.store.EnsureSociabuzzToken(accountID)
	if err != nil {
		return nil, err
	}
	channels, err := a.store.SociabuzzChannels()
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"robloxUsername": link.Username, "robloxUserId": link.UserID, "tiktokUsername": link.TikTokUsername,
		"saweria": key != "", "saweriaMasked": maskKey(key),
		"sociabuzzToken": sbToken, "sociabuzzChannel": channels[accountID],
	}, nil
}

// saveDonationSettings saves one donation card (Saweria or Sociabuzz) without touching the
// account link. A field that is absent is left alone; an empty string is rejected so a blank
// box can never wipe a working key.
func (a *API) saveDonationSettings(w http.ResponseWriter, r *http.Request, acc store.Account) {
	var in struct {
		SaweriaKey       *string `json:"saweriaKey"`
		SociabuzzChannel *string `json:"sociabuzzChannel"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	link, ok, err := a.store.LinkForAccount(acc.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal membaca")
		return
	}
	if !ok {
		writeErr(w, http.StatusBadRequest, "hubungkan akun game dulu")
		return
	}
	if in.SaweriaKey != nil {
		key := parseSaweriaKey(*in.SaweriaKey)
		switch {
		case strings.TrimSpace(*in.SaweriaKey) == "":
			writeErr(w, http.StatusBadRequest, "tempel URL overlay Saweria dulu")
			return
		case key == "":
			writeErr(w, http.StatusBadRequest, "URL Saweria tidak berisi stream key")
			return
		case !reSaweriaKey.MatchString(key):
			writeErr(w, http.StatusBadRequest, "stream key Saweria tidak valid")
			return
		}
		if _, err := a.store.SetSaweriaKey(acc.ID, key); err != nil {
			writeErr(w, http.StatusInternalServerError, "gagal menyimpan")
			return
		}
	}
	if in.SociabuzzChannel != nil {
		raw := *in.SociabuzzChannel
		channel := parseSociabuzzChannel(raw)
		switch {
		case strings.TrimSpace(raw) == "":
			writeErr(w, http.StatusBadRequest, "tempel URL overlay Sociabuzz dulu")
			return
		case isSociabuzzDashboard(raw):
			writeErr(w, http.StatusBadRequest, "itu alamat halaman dashboard Sociabuzz, salin URL widget overlay-nya (diawali sociabuzz.com/pro/tribe/)")
			return
		case channel == "":
			writeErr(w, http.StatusBadRequest, "URL Sociabuzz tidak berisi ID kanal")
			return
		case !reChannel.MatchString(channel):
			writeErr(w, http.StatusBadRequest, "id kanal Sociabuzz hanya boleh angka")
			return
		}
		if err := a.store.SetSociabuzzChannel(acc.ID, channel); err != nil {
			writeErr(w, http.StatusInternalServerError, "gagal menyimpan")
			return
		}
		a.ably.watch(acc.ID, channel)
	}
	view, err := a.settingsView(acc.ID, link)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal membaca")
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (a *API) saveStreamerSettings(w http.ResponseWriter, r *http.Request, acc store.Account) {
	var in struct {
		RobloxUsername   string `json:"robloxUsername"`
		TikTokUsername   string `json:"tiktokUsername"`
		SaweriaKey       string `json:"saweriaKey"`
		SociabuzzChannel string `json:"sociabuzzChannel"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	roblox := strings.TrimSpace(in.RobloxUsername)
	tiktok := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(in.TikTokUsername), "@"))
	if !reRobloxName.MatchString(roblox) {
		writeErr(w, http.StatusBadRequest, "username Roblox tidak valid")
		return
	}
	if !reTikTokName.MatchString(tiktok) {
		writeErr(w, http.StatusBadRequest, "username TikTok tidak valid")
		return
	}
	userID, name, err := lookupRobloxUser(r.Context(), roblox)
	if err != nil {
		log.Printf("roblox lookup: %v", err)
		writeErr(w, http.StatusBadGateway, "gagal menghubungi Roblox, coba lagi")
		return
	}
	if userID == 0 {
		writeErr(w, http.StatusNotFound, "akun Roblox \""+roblox+"\" tidak ditemukan")
		return
	}
	if isSociabuzzDashboard(in.SociabuzzChannel) {
		writeErr(w, http.StatusBadRequest, "itu alamat halaman dashboard Sociabuzz, salin URL widget overlay-nya (diawali sociabuzz.com/pro/tribe/)")
		return
	}
	channel := parseSociabuzzChannel(in.SociabuzzChannel)
	if strings.TrimSpace(in.SociabuzzChannel) != "" && channel == "" {
		writeErr(w, http.StatusBadRequest, "URL Sociabuzz tidak berisi ID kanal")
		return
	}
	if channel != "" && !reChannel.MatchString(channel) {
		writeErr(w, http.StatusBadRequest, "id kanal Sociabuzz hanya boleh angka")
		return
	}
	key := parseSaweriaKey(in.SaweriaKey)
	if strings.TrimSpace(in.SaweriaKey) != "" && key == "" {
		writeErr(w, http.StatusBadRequest, "URL Saweria tidak berisi stream key")
		return
	}
	if key != "" && !reSaweriaKey.MatchString(key) {
		writeErr(w, http.StatusBadRequest, "stream key Saweria tidak valid")
		return
	}
	err = a.store.SaveAccountLink(acc.ID, store.Link{UserID: userID, Username: name, TikTokUsername: tiktok})
	if errors.Is(err, store.ErrTaken) {
		writeErr(w, http.StatusConflict, "akun Roblox atau TikTok ini sudah dipakai streamer lain")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal menyimpan")
		return
	}
	// An empty field means "leave it as it is": the box is a password input that comes back
	// blank, so treating blank as "delete" would wipe the key on every unrelated save.
	if key != "" {
		if _, err := a.store.SetSaweriaKey(acc.ID, key); err != nil {
			writeErr(w, http.StatusInternalServerError, "gagal menyimpan")
			return
		}
	}
	if channel != "" {
		if err := a.store.SetSociabuzzChannel(acc.ID, channel); err != nil {
			writeErr(w, http.StatusInternalServerError, "gagal menyimpan")
			return
		}
		a.ably.watch(acc.ID, channel)
	}
	view, err := a.settingsView(acc.ID, store.Link{UserID: userID, Username: name, TikTokUsername: tiktok})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal menyimpan")
		return
	}
	writeJSON(w, http.StatusOK, view)
}

var robloxClient = &http.Client{Timeout: 8 * time.Second}

// lookupRobloxUser resolves a username to its userId and canonical spelling. 0 = no such user.
func lookupRobloxUser(ctx context.Context, username string) (int64, string, error) {
	body, _ := json.Marshal(map[string]any{"usernames": []string{username}, "excludeBannedUsers": true})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://users.roblox.com/v1/usernames/users", bytes.NewReader(body))
	if err != nil {
		return 0, "", err
	}
	req.Header.Set("content-type", "application/json")
	res, err := robloxClient.Do(req)
	if err != nil {
		return 0, "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return 0, "", errors.New("roblox users api: " + res.Status)
	}
	var out struct {
		Data []struct {
			ID   int64  `json:"id"`
			Name string `json:"name"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&out); err != nil {
		return 0, "", err
	}
	if len(out.Data) == 0 {
		return 0, "", nil
	}
	return out.Data[0].ID, out.Data[0].Name, nil
}

// ---------------------------------------------------------------- interactions

const maxInteractions = 300

func (a *API) interactions(w http.ResponseWriter, r *http.Request, acc store.Account) {
	g, ok := gameFromQuery(w, r)
	if !ok {
		return
	}
	if !g.Ready {
		writeJSON(w, http.StatusOK, map[string]any{"items": []store.Interaction{}, "ready": false})
		return
	}
	var list []store.Interaction
	var err error
	if g.ID == defaultGameID {
		list, err = a.store.Interactions(acc.ID)
	} else {
		list, err = a.store.GameInteractions(acc.ID, g.ID)
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal membaca")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": list, "ready": true})
}

func (a *API) saveInteractions(w http.ResponseWriter, r *http.Request, acc store.Account) {
	g, ok := gameFromQuery(w, r)
	if !ok {
		return
	}
	if !g.Ready {
		writeErr(w, http.StatusConflict, g.Name+" belum tersambung ke panel, aturannya belum bisa disimpan")
		return
	}
	var in struct {
		Items []store.Interaction `json:"items"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if len(in.Items) > maxInteractions {
		writeErr(w, http.StatusBadRequest, "maksimal 300 aturan")
		return
	}
	seen := map[int64]bool{}
	clean := make([]store.Interaction, 0, len(in.Items))
	for _, it := range in.Items {
		it.GiftName = strings.TrimSpace(it.GiftName)
		act, ok := g.action(it.Action)
		if it.GiftID <= 0 || it.GiftName == "" || len(it.GiftName) > 60 || !ok {
			writeErr(w, http.StatusBadRequest, "aturan tidak valid: "+it.GiftName)
			return
		}
		switch {
		// 0 = the game's own value. In a game whose panel has its own values (FollowsGame) a
		// number equal to the default is still the streamer's choice, so it is kept.
		case act.Param == nil || it.Value == 0 || !g.FollowsGame && it.Value == act.Param.Default:
			it.Value = 0
		case it.Value < act.Param.Min || it.Value > act.Param.Max:
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("jumlah %s untuk %s harus %d–%d", act.Param.Unit, it.GiftName, act.Param.Min, act.Param.Max))
			return
		}
		switch {
		case act.Power == nil || it.Power == 0:
			it.Power = 0
		case it.Power < act.Power.Min || it.Power > act.Power.Max:
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("power untuk %s harus %.1f–%.1f", it.GiftName, act.Power.Min, act.Power.Max))
			return
		default:
			it.Power = math.Round(it.Power*10) / 10
		}
		if seen[it.GiftID] {
			continue
		}
		seen[it.GiftID] = true
		clean = append(clean, it)
	}
	var err error
	if g.ID == defaultGameID {
		err = a.store.ReplaceInteractions(acc.ID, clean)
	} else {
		err = a.store.ReplaceGameInteractions(acc.ID, g.ID, clean)
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal menyimpan")
		return
	}
	a.hub.Publish(acc.ID, overlay.Event{Type: "layout"}) // open overlays reload their gift list
	writeJSON(w, http.StatusOK, map[string]any{"items": clean})
}

// streamerStatus tells the panel whether the streamer's Roblox account is in a game
// server right now (from the game's presence reports).
func (a *API) streamerStatus(w http.ResponseWriter, r *http.Request, acc store.Account) {
	out := map[string]any{"linked": false, "robloxOnline": false}
	link, ok, err := a.store.LinkForAccount(acc.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal membaca")
		return
	}
	if ok {
		out["linked"] = true
		out["robloxUsername"] = link.Username
		if link.TikTokUsername != "" {
			out["tiktokUsername"] = link.TikTokUsername
			out["tiktok"] = a.tiktokLiveStatus(r.Context(), link.TikTokUsername)
		}
		p, online, err := a.store.PresenceFor(link.UserID, a.cfg.PresenceTTL)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "gagal membaca")
			return
		}
		out["robloxOnline"] = online
		if online {
			out["server"] = shortJob(p.JobID)
			out["lastSeen"] = p.UpdatedAt
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func shortJob(id string) string {
	if strings.HasPrefix(id, "studio-") {
		return "Studio"
	}
	if len(id) > 8 {
		return id[:8]
	}
	return id
}

// streamerTestGift sends a test gift to the streamer's own Roblox account, through the
// same queue and interaction table as a real one.
func (a *API) streamerTestGift(w http.ResponseWriter, r *http.Request, acc store.Account) {
	g, ok := gameFromQuery(w, r) // no ?game= (older panel) means Blox Vacuum
	if !ok {
		return
	}
	if !a.testLimit.Allow("acc:" + acc.Username) {
		writeErr(w, http.StatusTooManyRequests, "terlalu cepat, tunggu sebentar")
		return
	}
	var in struct {
		GiftID   int64  `json:"giftId"`
		GiftName string `json:"giftName"`
		Coins    int    `json:"coins"`
		Amount   int    `json:"amount"`
		Sender   string `json:"sender"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	link, ok, err := a.store.LinkForAccount(acc.ID)
	if err != nil || !ok {
		writeErr(w, http.StatusBadRequest, "isi dulu username Roblox dan TikTok di Pengaturan")
		return
	}
	if in.GiftName == "" || len(in.GiftName) > 60 {
		writeErr(w, http.StatusBadRequest, "gift wajib")
		return
	}
	// A test only makes sense when the streamer is in a game server to receive it.
	p, online, err := a.store.PresenceFor(link.UserID, a.cfg.PresenceTTL)
	if err != nil || !online {
		writeErr(w, http.StatusConflict, "akun Roblox "+link.Username+" belum ada di server game, masuk ke game dulu")
		return
	}
	if presenceGame(p) != g.ID {
		writeErr(w, http.StatusConflict, "akun Roblox "+link.Username+" sedang di game lain, buka "+g.Name+" dulu")
		return
	}
	if in.Amount < 1 || in.Amount > 100 {
		in.Amount = 1
	}
	in.Sender = cutRunes(in.Sender, 30) // cutting bytes could split an emoji
	a.acceptGift(w, webhookBody{
		UserID: link.UserID, Username: link.Username, Sender: in.Sender,
		GiftID: in.GiftID, Gift: in.GiftName, Coins: in.Coins, Amount: in.Amount, game: g.ID,
	}, acc.ID)
}

// cutRunes keeps at most n characters without splitting a multi-byte one.
func cutRunes(s string, n int) string {
	if len(s) <= n {
		return s
	}
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}
