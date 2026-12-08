package httpapi

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"bloxvacuum-streamerpanel/internal/bridge"
	"bloxvacuum-streamerpanel/internal/config"
	"bloxvacuum-streamerpanel/internal/store"
)

func TestCommentText(t *testing.T) {
	set := defaultCommentTTS()
	filter := defaultTTS() // built-in bad word filter on
	cases := []struct{ name, msg, want string }{
		{"✨Rina✨", "halo kak 😍😍", "Rina bilang halo kak"},
		{"budi_gaming", "gas 100 bang!!!", "budi gaming bilang gas seratus bang!!!"},
		{"x", "wk", ""},        // too short
		{"x", "😂😂😂", ""},       // only emoji
		{"x", "anjing lu", ""}, // nothing left but one short word
		{"", "cek https://evil.example/x ini", "Penonton bilang cek ini"},
	}
	for _, c := range cases {
		if got := commentText(set, filter, c.name, c.msg); got != c.want {
			t.Errorf("%q/%q: got %q, want %q", c.name, c.msg, got, c.want)
		}
	}
}

func TestCommentSettingsClean(t *testing.T) {
	s := defaultCommentTTS()
	s.Template = "{nama} saja"
	if s.clean() == nil {
		t.Fatal("a template without {pesan} must be refused")
	}
	s = defaultCommentTTS()
	s.Engine, s.Gap = "weird", 1
	if err := s.clean(); err != nil || s.Engine != "browser" || s.Gap != 3 {
		t.Fatalf("clean: %v %+v", err, s)
	}
}

func TestOverlayHasComments(t *testing.T) {
	if !overlayHasComments([]byte(`[{"type":"donate"},{"type":"comments","hidden":false}]`)) {
		t.Fatal("widget not found")
	}
	if overlayHasComments([]byte(`[{"type":"comments","hidden":true}]`)) {
		t.Fatal("hidden widget counted")
	}
}

func TestCommentPicking(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	a := New(config.Config{DataDir: dir, PresenceTTL: time.Minute}, st, bridge.New(st, nil))
	set := defaultCommentTTS()
	set.Enabled, set.Gap, set.PerUser = true, 5, 60
	raw, _ := json.Marshal(set)
	if err := st.SetCommentTTSSettings(1, raw); err != nil {
		t.Fatal(err)
	}
	cursor := a.hub.Cursor(1)
	say := func(uid, handle, text string) {
		a.comments.take(commentMsg{account: 1, user: "host", line: []byte(
			`{"uid":"` + uid + `","handle":"` + handle + `","name":"` + handle + `","text":"` + text + `"}`)})
	}

	say("u1", "ani", "halo semua") // nobody listening yet: dropped
	a.comments.listening(1)
	say("u1", "ani", "halo semua")   // read
	say("u2", "budi", "mantap bang") // within the gap: dropped
	a.comments.mu.Lock()
	a.comments.state[1].last = time.Now().Add(-10 * time.Second) // the gap has passed
	a.comments.mu.Unlock()
	say("h", "host", "tes dari host") // the streamer: skipped
	say("u1", "ani", "lagi dong")     // same viewer within a minute: dropped
	say("u3", "cici", "!join")        // a command: skipped
	say("u3", "cici", "keren sekali") // read

	events, _, _ := a.hub.Poll(1, 0, cursor, 0, nil)
	var texts []string
	for _, e := range events {
		var ev struct {
			Type string `json:"type"`
			Data struct {
				Speak string `json:"speak"`
			} `json:"data"`
		}
		_ = json.Unmarshal(e, &ev)
		if ev.Type == "comment" {
			texts = append(texts, ev.Data.Speak)
		}
	}
	want := []string{"ani bilang halo semua", "cici bilang keren sekali"}
	if len(texts) != len(want) || texts[0] != want[0] || texts[1] != want[1] {
		t.Fatalf("read %q, want %q", texts, want)
	}
}
