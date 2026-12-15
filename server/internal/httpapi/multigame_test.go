package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"bloxvacuum-streamerpanel/internal/auth"
	"bloxvacuum-streamerpanel/internal/bridge"
	"bloxvacuum-streamerpanel/internal/config"
	"bloxvacuum-streamerpanel/internal/overlay"
	"bloxvacuum-streamerpanel/internal/store"
)

const testBridgeKey = "test-bridge-key"

func multiGameAPI(t *testing.T) (*API, store.Account) {
	t.Helper()
	s, err := store.Open(filepath.Join(t.TempDir(), "bridge.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	acc, err := s.CreateAccount("streamer_test", "x")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SaveAccountLink(acc.ID, store.Link{UserID: 42, Username: "RobloxTester", TikTokUsername: "tt_test"}); err != nil {
		t.Fatal(err)
	}
	a := &API{
		cfg:   config.Config{BridgeKey: testBridgeKey, PresenceTTL: 5 * time.Minute, LongPollHold: time.Millisecond},
		store: s, bridge: bridge.New(s, nil), hub: overlay.NewHub(),
		testLimit: auth.NewLimiter(100, time.Minute),
	}
	return a, acc
}

func testGift(a *API, acc store.Account, game string) *httptest.ResponseRecorder {
	body := `{"giftId":5655,"giftName":"Rose","coins":1,"amount":1,"sender":"viewer_secret"}`
	r := httptest.NewRequest("POST", "/api/streamer/test-gift?game="+game, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	a.streamerTestGift(w, r, acc)
	return w
}

func gameReq(method, path, game, body string) *http.Request {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Bridge-Key", testBridgeKey)
	r.SetPathValue("game", game)
	return r
}

func presence(t *testing.T, a *API, job, session string) {
	t.Helper()
	w := httptest.NewRecorder()
	a.gameBridgePresence(w, gameReq("POST", "/api/game/mounthihu/presence", "mounthihu",
		`{"jobId":"`+job+`","userId":42,"username":"RobloxTester","session":"`+session+`"}`))
	if w.Code != http.StatusOK {
		t.Fatalf("presence: %d %s", w.Code, w.Body)
	}
}

func poll(t *testing.T, a *API, job string) []map[string]any {
	t.Helper()
	w := httptest.NewRecorder()
	a.gameBridgePoll(w, gameReq("GET", "/api/game/mounthihu/poll?jobId="+job, "mounthihu", ""))
	if w.Code != http.StatusOK {
		t.Fatalf("poll: %d %s", w.Code, w.Body)
	}
	var out struct{ Gifts []map[string]any }
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out.Gifts
}

func TestMountHihuTestGiftRouting(t *testing.T) {
	a, acc := multiGameAPI(t)
	// Same TikTok gift id, different rule per game.
	if err := a.store.ReplaceInteractions(acc.ID, []store.Interaction{{GiftID: 5655, GiftName: "Rose", Action: "Kotoran", Value: 9}}); err != nil {
		t.Fatal(err)
	}
	if w := testGift(a, acc, "mounthihu"); w.Code != http.StatusConflict {
		t.Fatalf("offline test should be refused, got %d", w.Code)
	}
	presence(t, a, "studio-job1", "sess1")
	if w := testGift(a, acc, "bloxvacuum"); w.Code != http.StatusConflict {
		t.Fatalf("Vacuum test while in Mount Hihu should be refused, got %d", w.Code)
	}
	if w := testGift(a, acc, "mounthihu"); w.Code != http.StatusConflict {
		t.Fatalf("unmapped Mount Hihu gift should be refused, got %d", w.Code)
	}
	if err := a.store.ReplaceGameInteractions(acc.ID, "mounthihu", []store.Interaction{{GiftID: 5655, GiftName: "Rose", Action: "kick_left", Value: 0, Power: 4.5}}); err != nil {
		t.Fatal(err)
	}
	if w := testGift(a, acc, "mounthihu"); w.Code != http.StatusOK {
		t.Fatalf("mapped test: %d %s", w.Code, w.Body)
	}
	gifts := poll(t, a, "studio-job1")
	if len(gifts) != 1 {
		t.Fatalf("want 1 gift, got %d", len(gifts))
	}
	g := gifts[0]
	if g["Action"] != "kick_left" || g["Power"] != 4.5 || g["Session"] != "sess1" {
		t.Fatalf("wrong delivery: %v", g)
	}
	if _, exists := g["Sender"]; exists || len(g) != 7 {
		t.Fatal("viewer name leaked to the game")
	}
	// Vacuum's old queue never sees it, and its old ack cannot ack it.
	if p, _ := a.store.Pending(10); len(p) != 0 {
		t.Fatalf("Mount Hihu gift reached the Vacuum dispatcher")
	}
	if n, _ := a.store.Ack([]string{g["TrxID"].(string)}); n != 0 {
		t.Fatal("legacy ack touched a Mount Hihu gift")
	}
	// A new login (toggle off/on) leaves the old session's gifts behind.
	presence(t, a, "studio-job1", "sess2")
	if gifts := poll(t, a, "studio-job1"); len(gifts) != 0 {
		t.Fatalf("stale session gift delivered: %d", len(gifts))
	}
	// ACK for the right game and server.
	presence(t, a, "studio-job1", "sess1")
	w := httptest.NewRecorder()
	a.gameBridgeAck(w, gameReq("POST", "/api/game/mounthihu/ack", "mounthihu",
		`{"jobId":"studio-job1","trxIds":["`+g["TrxID"].(string)+`"]}`))
	if w.Code/100 != 2 {
		t.Fatalf("ack: %d", w.Code)
	}
	if gifts := poll(t, a, "studio-job1"); len(gifts) != 0 {
		t.Fatal("acked gift delivered again")
	}
}

func TestBridgeKeyRequired(t *testing.T) {
	a, _ := multiGameAPI(t)
	r := gameReq("GET", "/api/game/mounthihu/poll?jobId=x", "mounthihu", "")
	r.Header.Set("X-Bridge-Key", "wrong")
	w := httptest.NewRecorder()
	a.gameBridgePoll(w, r)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("want 401, got %d", w.Code)
	}
}

func TestMountHihuLiveTriggers(t *testing.T) {
	a, acc := multiGameAPI(t)
	call := func(method, game, body string, h func(http.ResponseWriter, *http.Request, store.Account)) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/streamer/live-triggers?game="+game, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h(w, r, acc)
		return w
	}
	// Vacuum's action is not valid in Mount Hihu, and the other way around.
	if w := call("PUT", "mounthihu", `{"items":[{"id":"f1","kind":"follow","on":true,"action":"Kotoran"}]}`, a.liveTriggersSave); w.Code != http.StatusBadRequest {
		t.Fatalf("Vacuum action saved for Mount Hihu: %d", w.Code)
	}
	if w := call("PUT", "mounthihu", `{"items":[{"id":"f1","kind":"follow","on":true,"action":"kick_left","value":3,"power":7.25}]}`, a.liveTriggersSave); w.Code != http.StatusOK {
		t.Fatalf("save: %d %s", w.Code, w.Body)
	}
	if w := call("PUT", "bloxvacuum", `{"items":[{"id":"v1","kind":"share","on":true,"action":"Helper"}]}`, a.liveTriggersSave); w.Code != http.StatusOK {
		t.Fatalf("vacuum save: %d %s", w.Code, w.Body)
	}
	if got := a.loadLiveTriggersFor(acc.ID, "mounthihu"); len(got) != 1 || got[0].Action != "kick_left" || got[0].Power != 7.3 {
		t.Fatalf("mount list: %+v", got)
	}
	if got := a.loadLiveTriggers(acc.ID); len(got) != 1 || got[0].Action != "Helper" {
		t.Fatalf("vacuum list changed: %+v", got)
	}
	presence(t, a, "studio-job2", "sess1")
	if a.playingGame(acc.ID) != "mounthihu" {
		t.Fatal("trigger engine would load the wrong game")
	}
	if w := call("POST", "bloxvacuum", `{"id":"v1"}`, a.liveTriggersTest); w.Code != http.StatusConflict {
		t.Fatalf("Vacuum trigger test while in Mount Hihu: %d", w.Code)
	}
	if w := call("POST", "mounthihu", `{"id":"f1"}`, a.liveTriggersTest); w.Code != http.StatusNoContent {
		t.Fatalf("trigger test: %d %s", w.Code, w.Body)
	}
	gifts := poll(t, a, "studio-job2")
	if len(gifts) != 1 || gifts[0]["Action"] != "kick_left" || gifts[0]["Value"] != 3.0 || gifts[0]["Power"] != 7.3 {
		t.Fatalf("trigger delivery: %v", gifts)
	}
}
