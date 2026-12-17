package httpapi

import (
	"crypto/hmac"
	"net/http"
	"regexp"
	"strings"
	"time"

	"bloxvacuum-streamerpanel/internal/auth"
	"bloxvacuum-streamerpanel/internal/store"
)

// Keep the integration off the web listener, including requests forwarded
// by a local reverse proxy. Never mount this handler on the public mux.
const WardenAddress = "127.0.0.1:18787"

func (a *API) WardenHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/warden/sync", a.wardenSyncAccounts)
	mux.HandleFunc("POST /api/warden/ticket", a.wardenTicket)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != WardenAddress || r.Header.Get("Origin") != "" || r.Header.Get("Forwarded") != "" || r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("X-Forwarded-Host") != "" || r.Header.Get("X-Forwarded-Proto") != "" {
			http.NotFound(w, r)
			return
		}
		limit := int64(4096)
		if r.URL.Path == "/api/warden/sync" {
			limit = 1 << 20
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		mux.ServeHTTP(w, r)
	})
}

var wardenID = regexp.MustCompile("^[0-9]{15,20}$")
var wardenClaim = regexp.MustCompile("^[0-9a-fA-F]{12}$")
var wardenToken = regexp.MustCompile("^[a-f0-9]{64}$")

func (a *API) wardenAuthorized(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Cache-Control", "no-store")
	if len(a.cfg.WardenSecret) < 32 || r.Header.Get("X-Confirm") != "yes" || !hmac.Equal([]byte(r.Header.Get("Authorization")), []byte("Bearer "+a.cfg.WardenSecret)) {
		writeErr(w, 403, "Akses ditolak.")
		return false
	}
	return true
}

func (a *API) wardenSyncAccounts(w http.ResponseWriter, r *http.Request) {
	if !a.wardenAuthorized(w, r) {
		return
	}
	var body struct {
		Grants []store.WardenGrant `json:"grants"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Grants == nil {
		writeErr(w, 400, "Daftar akses wajib diisi.")
		return
	}
	seen := map[string]bool{}
	for i := range body.Grants {
		g := &body.Grants[i]
		g.TikTok = strings.ToLower(g.TikTok)
		if !wardenID.MatchString(g.Discord) || seen[g.Discord] || g.Roblox <= 0 || !reRobloxName.MatchString(g.Name) || !reTikTokName.MatchString(g.TikTok) || !wardenClaim.MatchString(g.Claim) {
			writeErr(w, 400, "Data akses tidak valid.")
			return
		}
		seen[g.Discord] = true
	}
	a.wardenSync.Lock()
	defer a.wardenSync.Unlock()
	conflicts, err := a.store.SyncWarden(body.Grants)
	if err != nil {
		writeErr(w, 500, "Sinkronisasi gagal.")
		return
	}
	writeJSON(w, 200, map[string]int{"conflicts": conflicts})
}

func (a *API) wardenTicket(w http.ResponseWriter, r *http.Request) {
	if !a.wardenAuthorized(w, r) {
		return
	}
	var g store.WardenGrant
	if !decodeJSON(w, r, &g) {
		return
	}
	if !wardenID.MatchString(g.Discord) || g.Roblox <= 0 || !wardenClaim.MatchString(g.Claim) {
		writeErr(w, 400, "Permintaan tidak valid.")
		return
	}
	if !a.loginLimit.Allow("warden:" + g.Discord) {
		writeErr(w, 429, "Coba lagi nanti.")
		return
	}
	token, hash, err := auth.NewToken()
	if err != nil {
		writeErr(w, 500, "Gagal membuat tautan.")
		return
	}
	if err = a.store.WardenTicket(g, hash); err != nil {
		if a.store.HasStandaloneLink(g.Roblox) {
			writeErr(w, 409, "Gunakan login biasa.")
			return
		}
		writeErr(w, 403, "Akun panel belum aktif.")
		return
	}
	writeJSON(w, 200, map[string]string{"ticket": token})
}

func (a *API) discordLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if len(a.cfg.WardenSecret) < 32 || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		writeErr(w, 403, "Login Discord tidak tersedia.")
		return
	}
	var in struct {
		Ticket string `json:"ticket"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if !wardenToken.MatchString(in.Ticket) || !a.loginLimit.Allow("discord:"+clientIP(r)) {
		writeErr(w, 400, "Minta tautan baru lewat /panel.")
		return
	}
	token, hash, err := auth.NewToken()
	if err != nil {
		writeErr(w, 500, "Gagal membuat sesi.")
		return
	}
	expires := time.Now().Add(a.cfg.SessionTTL)
	acc, err := a.store.RedeemWarden(auth.HashToken(in.Ticket), hash, expires)
	if err != nil {
		writeErr(w, 403, "Tautan sudah dipakai atau kedaluwarsa. Minta lagi lewat /panel.")
		return
	}
	if acc.Role == "admin" && expires.After(time.Now().Add(time.Hour)) {
		expires = time.Now().Add(time.Hour)
	}
	setSessionCookie(w, r, token, expires)
	writeJSON(w, 200, accountJSON(acc))
}
