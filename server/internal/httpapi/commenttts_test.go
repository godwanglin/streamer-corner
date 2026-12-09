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
	s.Engine, s.Gap = "weird", -5
	if err := s.clean(); err != nil || s.Engine != "browser" || s.Gap != 0 {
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
	set.Enabled, set.Gap, set.PerUser = true, 1, 60
	raw, _ := json.Marshal(set)
	if err := st.SetCommentTTSSettings(1, raw); err != nil {
		t.Fatal(err)
	}
	cursor := a.hub.Cursor(1)
	say := func(uid, handle, text string) {
		a.comments.take(commentMsg{account: 1, user: "host", line: []byte(
			`{"uid":"` + uid + `","handle":"` + handle + `","name":"` + handle + `","text":"` + text + `"}`)})
	}
	read := func() []string {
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
		return texts
	}

	say("u1", "ani", "halo semua") // nobody listening yet: dropped
	a.comments.listening(1)
	say("u1", "ani", "halo semua")    // read
	say("u2", "budi", "mantap bang")  // within the gap: waits for it
	say("u4", "dodi", "keren abis")   // waits too, after budi
	say("u2", "budi", "mantap bang")  // same viewer waiting already: replaces, not doubled
	say("h", "host", "tes dari host") // the streamer: skipped
	say("u1", "ani", "lagi dong")     // same viewer within a minute: dropped
	say("u3", "cici", "!join")        // a command: skipped

	want := []string{"ani bilang halo semua", "budi bilang mantap bang", "dodi bilang keren abis"}
	var texts []string
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		if texts = read(); len(texts) >= len(want) {
			break
		}
	}
	if len(texts) != len(want) {
		t.Fatalf("read %q, want %q", texts, want)
	}
	for i := range want {
		if texts[i] != want[i] {
			t.Fatalf("read %q, want %q", texts, want)
		}
	}
	a.comments.forget(1)
}

func TestCommentTTSPlayOnLangVoice(t *testing.T) {
	s := defaultCommentTTS()
	s.PlayOn, s.Lang, s.Voice = "obs", "id-ID; drop", "  Microsoft Ardi Online  "
	if err := s.clean(); err != nil {
		t.Fatal(err)
	}
	if s.PlayOn != "panel" || s.Lang != "id-ID" || s.Voice != "Microsoft Ardi Online" {
		t.Fatalf("clean: %+v", s)
	}
	s.PlayOn, s.Lang = "panel", "en-US"
	if err := s.clean(); err != nil || s.PlayOn != "panel" || s.Lang != "en-US" {
		t.Fatalf("keep: %v %+v", err, s)
	}
	if got := commentText(s, ttsSettings{}, "budi", "beli 5 dong"); got != "budi bilang beli 5 dong" {
		t.Fatalf("english keeps digits: %q", got)
	}
}

func TestJoinBatch(t *testing.T) {
	name, shown, spoken := joinBatch([]batchPiece{
		{name: "ani", shown: "halo", spoken: "ani bilang halo"},
		{name: "budi", shown: "mantap!", spoken: "budi bilang mantap!"},
		{name: "cici", shown: "gas", spoken: "cici bilang gas"},
	})
	if name != "ani, budi, cici" || shown != "halo · mantap! · gas" {
		t.Fatalf("caption: %q / %q", name, shown)
	}
	if spoken != "ani bilang halo. budi bilang mantap! cici bilang gas." {
		t.Fatalf("spoken: %q", spoken)
	}
	if n, s, sp := joinBatch([]batchPiece{{"a", "b", "a bilang b"}}); n != "a" || s != "b" || sp != "a bilang b" {
		t.Fatalf("single: %q %q %q", n, s, sp)
	}
}
