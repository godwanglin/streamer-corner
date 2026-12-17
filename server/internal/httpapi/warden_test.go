package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"bloxvacuum-streamerpanel/internal/auth"
	"bloxvacuum-streamerpanel/internal/config"
	"bloxvacuum-streamerpanel/internal/store"
)

func TestWardenListenerIsolation(t *testing.T) {
	key, _, err := auth.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	a := &API{cfg: config.Config{WardenSecret: key}, mux: http.NewServeMux()}
	a.routes()
	internal := a.WardenHandler()
	for _, path := range []string{"/api/warden/sync", "/api/warden/ticket"} {
		for _, tc := range []struct {
			name                    string
			handler                 http.Handler
			host, forwarded, secret string
			want                    int
		}{
			{"public with valid secret", a.Handler(), "streamer.devnuby.id", "", key, 404},
			{"public with forged host", a.Handler(), WardenAddress, "", key, 404},
			{"proxy to internal", internal, WardenAddress, "192.0.2.3", key, 404},
			{"wrong host", internal, "streamer.devnuby.id", "", key, 404},
			{"wrong secret", internal, WardenAddress, "", "wrong", 403},
			{"authorized but invalid payload", internal, WardenAddress, "", key, 400},
		} {
			r := httptest.NewRequest("POST", "http://"+tc.host+path, strings.NewReader("{}"))
			r.RemoteAddr = "127.0.0.1:23456"
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Authorization", "Bearer "+tc.secret)
			r.Header.Set("X-Confirm", "yes")
			if tc.forwarded != "" {
				r.Header.Set("X-Forwarded-For", tc.forwarded)
			}
			w := httptest.NewRecorder()
			tc.handler.ServeHTTP(w, r)
			if w.Code != tc.want {
				t.Errorf("%s %s: got %d, want %d", tc.name, path, w.Code, tc.want)
			}
		}
	}
	r := httptest.NewRequest("POST", "http://"+WardenAddress+"/api/auth/discord", nil)
	w := httptest.NewRecorder()
	internal.ServeHTTP(w, r)
	if w.Code != 404 {
		t.Fatal("public login mounted on internal listener")
	}
}

func TestWardenFlow(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	key, _, err := auth.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	a := &API{store: db, cfg: config.Config{WardenSecret: key, SessionTTL: time.Hour}, mux: http.NewServeMux(), loginLimit: auth.NewLimiter(20, time.Minute)}
	a.routes()
	internal := a.WardenHandler()
	send := func(path string, body any, private bool, code int) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		handler := a.Handler()
		origin := "https://panel.test"
		if strings.HasPrefix(path, "warden/") {
			handler = internal
			origin = "http://" + WardenAddress
		}
		r := httptest.NewRequest("POST", origin+"/api/"+path, bytes.NewReader(raw))
		r.Header.Set("Content-Type", "application/json")
		if private {
			r.Header.Set("Authorization", "Bearer "+key)
			r.Header.Set("X-Confirm", "yes")
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s got %d want %d", path, w.Code, code)
		}
		return w
	}
	g := store.WardenGrant{Discord: "100000000000000001", Roblox: 15, Name: "RobloxTest", TikTok: "tt_test", Claim: "ABCDEF123456"}
	grants := map[string]any{"grants": []store.WardenGrant{g}}
	send("warden/sync", grants, false, 403)
	send("warden/sync", map[string]any{}, true, 400)
	send("warden/sync", grants, true, 200)
	send("warden/sync", grants, true, 200)
	send("warden/ticket", g, false, 403)
	if _, _, err := db.AccountForLogin(g.Name); err == nil {
		t.Fatal("password login enabled")
	}
	issue := func() map[string]string {
		w := send("warden/ticket", g, true, 200)
		var out map[string]string
		if json.Unmarshal(w.Body.Bytes(), &out) != nil || len(out["ticket"]) != 64 {
			t.Fatal("missing ticket")
		}
		return out
	}
	old, fresh := issue(), issue()
	send("auth/discord", old, false, 403)
	login := send("auth/discord", fresh, false, 200)
	send("auth/discord", fresh, false, 403)
	cookie := login.Result().Cookies()[0]
	if !cookie.HttpOnly || !cookie.Secure {
		t.Fatal("unsafe cookie")
	}
	hash := auth.HashToken(cookie.Value)
	account, err := db.SessionAccount(hash)
	if err != nil || account.Role != "streamer" || account.Username != g.Name {
		t.Fatal("incorrect account")
	}
	link, ok, err := db.LinkForAccount(account.ID)
	if err != nil || !ok || link.UserID != g.Roblox || link.TikTokUsername != g.TikTok {
		t.Fatal("wrong link")
	}
	link.UserID++
	if db.SaveAccountLink(account.ID, link) == nil {
		t.Fatal("changed managed identity")
	}
	pending := issue()
	send("warden/sync", map[string]any{"grants": []store.WardenGrant{}}, true, 200)
	send("auth/discord", pending, false, 403)
	send("warden/ticket", g, true, 403)
	if _, err := db.SessionAccount(hash); err == nil {
		t.Fatal("revoked session works")
	}
	g.Claim = "ABCDEF123457"
	other := g
	other.Discord = "100000000000000002"
	conflict := send("warden/sync", map[string]any{"grants": []store.WardenGrant{other}}, true, 200)
	if !strings.Contains(conflict.Body.String(), `"conflicts":1`) {
		t.Fatal("collision not blocked")
	}
	send("warden/ticket", other, true, 403)
	send("warden/sync", map[string]any{"grants": []store.WardenGrant{g}}, true, 200)
	if _, err := db.SessionAccount(hash); err == nil {
		t.Fatal("old cookie restored")
	}
	next := send("auth/discord", issue(), false, 200)
	acc, err := db.SessionAccount(auth.HashToken(next.Result().Cookies()[0].Value))
	if err != nil || acc.ID != account.ID {
		t.Fatal("reclaim lost account")
	}
}
