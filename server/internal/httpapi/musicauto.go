package httpapi

import (
	"context"
	"encoding/json"
	"log"
	"strings"
	"time"
)

// Autoplay: when nobody has a song waiting, the player goes on with songs like the last one
// (YouTube's own "Mix" of that video, read through yt-dlp like any search). Requests always come
// first: they are queued ahead of the recommendations, and with AutoCut a request that arrives
// while a recommended song plays starts right away.

const (
	autoKeep      = 8  // recommendations kept ready
	autoRecentMax = 80 // songs remembered so autoplay does not repeat them
	autoMixFor    = 45 * time.Second
	autoPanelFor  = 90 * time.Second // autoplay goes on only while a panel's mini player is open
)

// panelOpen: a panel's mini player asked for the queue (it does every few seconds).
func (mb *musicBox) panelOpen(accountID int64) {
	mb.mu.Lock()
	mb.player(accountID, nil).panelAt = time.Now()
	mb.mu.Unlock()
}

// remember notes a song that started, so recommendations skip it. mb.mu is held.
func (p *musicPlayer) remember(videoID string) {
	if videoID == "" {
		return
	}
	p.recent = append(p.recent, videoID)
	if len(p.recent) > autoRecentMax {
		p.recent = p.recent[len(p.recent)-autoRecentMax:]
	}
}

func (p *musicPlayer) played(videoID string) bool {
	for _, id := range p.recent {
		if id == videoID {
			return true
		}
	}
	for _, s := range p.queue {
		if s.VideoID == videoID {
			return true
		}
	}
	return p.current != nil && p.current.VideoID == videoID
}

// seed is the song recommendations follow: the one playing, else the last one played.
func (p *musicPlayer) seed() string {
	if p.current != nil {
		return p.current.VideoID
	}
	if len(p.history) > 0 {
		return p.history[0].VideoID
	}
	return ""
}

// started runs after a song began playing: it is remembered, and recommendations are fetched
// ahead of time (following a request at once, so autoplay matches what viewers asked for).
// mb.mu is held.
func (mb *musicBox) started(accountID int64, p *musicPlayer) {
	if p.current == nil {
		return
	}
	p.remember(p.current.VideoID)
	if !p.set.Autoplay || len(p.queue) > 0 {
		return
	}
	if !p.current.Auto || len(p.auto) < 2 {
		mb.refill(accountID, p, false)
	}
}

// autoNext starts the next recommended song when nothing waits; true when one started. fetch:
// ask for more when none is ready (never from the fetch itself, so it cannot loop). mb.mu is held.
func (mb *musicBox) autoNext(accountID int64, p *musicPlayer, fetch bool) bool {
	if !p.set.Enabled || !p.set.Autoplay || !mb.resolver.ready() || len(p.queue) > 0 {
		return false
	}
	if time.Since(p.panelAt) > autoPanelFor {
		return false // nobody would hear it: no endless playing to a closed panel
	}
	for len(p.auto) > 0 {
		s := p.auto[0]
		p.auto = p.auto[1:]
		if p.played(s.VideoID) || s.Duration > p.set.MaxDuration {
			continue
		}
		s.ID = randomHex(6)
		p.current, p.startedAt, p.pausedAt = &s, time.Now(), time.Time{}
		if p.held {
			p.pausedAt = p.startedAt
		}
		mb.schedule(accountID, p)
		mb.started(accountID, p)
		return true
	}
	if fetch {
		mb.refill(accountID, p, true)
	}
	return false
}

// refill looks up songs like the seed in the background. play: start one when they arrive and
// the player is still idle. mb.mu is held.
func (mb *musicBox) refill(accountID int64, p *musicPlayer, play bool) {
	if play {
		p.autoWant = true
	}
	seed := p.seed()
	if seed == "" || p.autoBusy || !mb.resolver.ready() {
		return
	}
	p.autoBusy = true
	set := p.set
	skip := map[string]bool{seed: true}
	for _, id := range p.recent {
		skip[id] = true
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), autoMixFor)
		list, err := mb.resolver.mix(ctx, seed, set, skip)
		cancel()
		mb.mu.Lock()
		defer mb.mu.Unlock()
		if mb.players[accountID] != p {
			return
		}
		p.autoBusy = false
		want := p.autoWant
		p.autoWant = false
		if err != nil {
			log.Printf("music: rekomendasi gagal: %v", err)
			return
		}
		p.auto = list
		if want && p.current == nil && len(p.queue) == 0 {
			mb.autoNext(accountID, p, false)
		}
		mb.publish(accountID, p) // the new song, or just what plays next
	}()
}

// mix reads YouTube's Mix of a video: songs like it, in YouTube's order, without the ones in
// skip, too long ones, live streams, and "1 hour / full album / reaction…" videos. The first
// few are checked to be playable outside YouTube.
func (r *musicResolver) mix(ctx context.Context, seed string, set musicSettings, skip map[string]bool) ([]song, error) {
	if !reVideoID.MatchString(seed) {
		return nil, errMusicNotFound
	}
	out, err := r.run(ctx, "--flat-playlist", "-J", "--playlist-end", "30", "--",
		"https://www.youtube.com/watch?v="+seed+"&list=RD"+seed)
	if err != nil {
		return nil, err
	}
	var res struct {
		Entries []struct {
			ID         string  `json:"id"`
			Title      string  `json:"title"`
			Channel    string  `json:"channel"`
			Uploader   string  `json:"uploader"`
			Duration   float64 `json:"duration"`
			LiveStatus string  `json:"live_status"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(out, &res); err != nil {
		return nil, err
	}
	var list []song
	checked := 0
	for _, e := range res.Entries {
		if len(list) >= autoKeep || checked >= autoKeep+4 {
			break
		}
		if !reVideoID.MatchString(e.ID) || skip[e.ID] || e.LiveStatus == "is_live" || e.LiveStatus == "is_upcoming" {
			continue
		}
		d := int(e.Duration)
		if d < 60 || d > set.MaxDuration {
			continue
		}
		if reNoise.MatchString(strings.ToLower(e.Title)) {
			continue
		}
		checked++
		if _, ok := embedTitle(ctx, e.ID); !ok {
			continue
		}
		ch := e.Channel
		if ch == "" {
			ch = e.Uploader
		}
		list = append(list, song{VideoID: e.ID, Title: e.Title, Channel: ch, Duration: d, By: "Otomatis", Source: "auto", Auto: true})
	}
	if len(list) == 0 {
		return nil, errMusicNotFound
	}
	return list, nil
}
