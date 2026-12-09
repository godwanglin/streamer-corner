package httpapi

import (
	"context"
	"os"
	"os/exec"
	"testing"

	"bloxvacuum-streamerpanel/internal/overlay"
	"time"
)

func TestParseMusicCommand(t *testing.T) {
	cases := []struct{ in, cmd, arg string }{
		{"!play Dan - Sheila on 7", "play", "Dan - Sheila on 7"},
		{"!REQ  Separuh Aku", "play", "Separuh Aku"},
		{"!sr, https://youtu.be/dGcGbF4ex5o", "play", "https://youtu.be/dGcGbF4ex5o"},
		{"!play", "play", ""},
		{"!batal", "undo", ""},
		{"!skip", "skip", ""},
		{"play Dan", "", ""},
		{"!player satu", "", ""},
		{"halo !play x", "", ""},
	}
	for _, c := range cases {
		cmd, arg := parseMusicCommand(c.in)
		if cmd != c.cmd || arg != c.arg {
			t.Errorf("%q -> (%q,%q), want (%q,%q)", c.in, cmd, arg, c.cmd, c.arg)
		}
	}
}

func TestYoutubeID(t *testing.T) {
	cases := map[string]string{
		"https://youtu.be/dGcGbF4ex5o":                    "dGcGbF4ex5o",
		"https://www.youtube.com/watch?v=dGcGbF4ex5o&t=3": "dGcGbF4ex5o",
		"https://music.youtube.com/watch?v=dGcGbF4ex5o":   "dGcGbF4ex5o",
		"https://youtube.com/shorts/dGcGbF4ex5o":          "dGcGbF4ex5o",
		"https://evil.example/watch?v=dGcGbF4ex5o":        "",
		"https://www.youtube.com/watch?v=--rm-rf":         "",
		"javascript:alert(1)":                             "",
	}
	for in, want := range cases {
		if got := youtubeID(in); got != want {
			t.Errorf("%q -> %q, want %q", in, got, want)
		}
	}
}

func TestMusicQueueLimits(t *testing.T) {
	a := &API{}
	a.hub = nil
	mb := &musicBox{api: a, players: map[int64]*musicPlayer{}}
	p := mb.player(1, &musicSettings{Enabled: true, QueueMax: 3, PerUser: 1, Cooldown: 60, MaxDuration: 300})
	now := time.Now()
	if err := p.check("v1", false, now); err != nil {
		t.Fatal(err)
	}
	p.queue = append(p.queue, song{ID: "a", VideoID: "x", uid: "v1"})
	p.lastReq["v1"] = now
	if err := p.check("v1", false, now); err == nil {
		t.Fatal("second song of the same viewer should be refused")
	}
	if err := p.check("v1", true, now); err != nil {
		t.Fatal("the streamer has no per-viewer limit")
	}
	p.queue = append(p.queue, song{ID: "b"}, song{ID: "c"})
	if err := p.check("v2", false, now); err == nil {
		t.Fatal("full queue should refuse")
	}
	if !p.duplicate("x") || p.duplicate("y") {
		t.Fatal("duplicate check")
	}
	p.set.Enabled = false
	if err := p.check("v3", true, now); err == nil {
		t.Fatal("closed requests should refuse even the streamer")
	}
}

// Real lookups: only with MUSIC_LIVE=1 and yt-dlp installed (they go to YouTube and Spotify).
func TestMusicResolveLive(t *testing.T) {
	if os.Getenv("MUSIC_LIVE") != "1" {
		t.Skip("MUSIC_LIVE=1 untuk tes ke YouTube/Spotify")
	}
	if _, err := exec.LookPath("yt-dlp"); err != nil {
		t.Skip("yt-dlp tidak ada")
	}
	r := newMusicResolver("yt-dlp")
	set := defaultMusic()
	for _, q := range []string{"Dan - Sheila on 7", "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT", "https://youtu.be/dGcGbF4ex5o"} {
		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
		s, err := r.resolve(ctx, q, set)
		cancel()
		if err != nil {
			t.Errorf("%s: %v", q, err)
			continue
		}
		t.Logf("%s -> %s %q (%s) %ds", s.Source, s.VideoID, s.Title, s.Channel, s.Duration)
		if s.Source == "spotify" && (!reSpotifyCover.MatchString(s.Cover) || len(s.Tint) != 7) {
			t.Errorf("spotify cover/tint missing: %q %q", s.Cover, s.Tint)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	if _, err := r.resolve(ctx, "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M", set); err == nil {
		t.Error("playlist should be refused")
	}
}

func TestMusicMediaHold(t *testing.T) {
	a := &API{hub: overlay.NewHub()}
	mb := &musicBox{api: a, players: map[int64]*musicPlayer{}}
	mb.mu.Lock()
	p := mb.player(1, &musicSettings{Enabled: true, QueueMax: 5, PerUser: 2, MaxDuration: 300})
	mb.add(1, p, song{VideoID: "dGcGbF4ex5o", Duration: 200})
	mb.mu.Unlock()
	mb.hold(1, true)
	if p.pausedAt.IsZero() || !p.held {
		t.Fatal("a media share should pause the song")
	}
	time.Sleep(30 * time.Millisecond)
	mb.hold(1, false)
	if !p.pausedAt.IsZero() || p.held {
		t.Fatal("the song should resume after the media share")
	}
	if e := p.elapsed(time.Now()); e > 25*time.Millisecond {
		t.Fatalf("resumed from the wrong second: %v", e)
	}
	// paused by hand: a media share must not resume it
	_ = mb.control(1, "pause", "")
	mb.hold(1, true)
	mb.hold(1, false)
	if p.pausedAt.IsZero() {
		t.Fatal("a song paused by the streamer must stay paused")
	}
	mb.mu.Lock()
	if p.timer != nil {
		p.timer.Stop()
	}
	mb.mu.Unlock()
}
