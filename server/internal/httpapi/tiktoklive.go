package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Whether a TikTok account is live right now, from TikTok's public web endpoint (the one the
// tiktok.com profile page uses). The panel polls often, so answers are cached per username.

const tiktokLiveTTL = 45 * time.Second

type tiktokLive struct {
	Live    bool   `json:"live"`
	RoomID  string `json:"roomId,omitempty"`
	Checked int64  `json:"checked"`
	Failed  bool   `json:"failed,omitempty"` // TikTok could not be asked; Live is the last known value
}

type tiktokLiveCache struct {
	mu    sync.Mutex
	items map[string]*tiktokLiveEntry
}

type tiktokLiveEntry struct {
	val  tiktokLive
	at   time.Time
	busy bool
}

var liveCache = &tiktokLiveCache{items: map[string]*tiktokLiveEntry{}}

var tiktokHTTP = &http.Client{Timeout: 8 * time.Second}

// tiktokLiveStatus returns the cached answer and refreshes it in the background when it is
// stale, so a status request never waits on TikTok for long. The first ask for a name waits.
func (a *API) tiktokLiveStatus(ctx context.Context, username string) tiktokLive {
	name := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(username), "@"))
	if name == "" {
		return tiktokLive{}
	}
	c := liveCache
	c.mu.Lock()
	e, ok := c.items[name]
	if !ok {
		// never let the map grow without bound: drop entries nobody asked about for a while
		// (pruned before the new one goes in, so it cannot remove itself)
		if len(c.items) >= 500 {
			for k, v := range c.items {
				if !v.busy && time.Since(v.at) > 10*time.Minute {
					delete(c.items, k)
				}
			}
		}
		e = &tiktokLiveEntry{}
		c.items[name] = e
	}
	fresh := !e.at.IsZero() && time.Since(e.at) < tiktokLiveTTL
	if fresh || e.busy {
		v := e.val
		c.mu.Unlock()
		return v
	}
	e.busy = true
	first := e.at.IsZero()
	c.mu.Unlock()

	refresh := func(ctx context.Context) tiktokLive {
		v, err := fetchTikTokLive(ctx, name)
		c.mu.Lock()
		defer c.mu.Unlock()
		if err != nil {
			v = e.val
			v.Failed = true
		}
		v.Checked = time.Now().UnixMilli()
		e.val, e.at, e.busy = v, time.Now(), false
		return v
	}
	if first {
		// not the request's context: a closed browser tab must not cache a "failed" answer
		return refresh(context.Background())
	}
	go refresh(context.Background())
	c.mu.Lock()
	v := e.val
	c.mu.Unlock()
	return v
}

func fetchTikTokLive(ctx context.Context, name string) (tiktokLive, error) {
	q := url.Values{}
	q.Set("aid", "1988")
	q.Set("app_name", "tiktok_web")
	q.Set("device_platform", "web_pc")
	q.Set("sourceType", "54")
	q.Set("uniqueId", name)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://www.tiktok.com/api-live/user/room/?"+q.Encode(), nil)
	if err != nil {
		return tiktokLive{}, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")
	req.Header.Set("Accept", "application/json")
	res, err := tiktokHTTP.Do(req)
	if err != nil {
		return tiktokLive{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return tiktokLive{}, fmt.Errorf("tiktok live: status %d", res.StatusCode)
	}
	var in struct {
		Data struct {
			User struct {
				RoomID string `json:"roomId"`
				Status int    `json:"status"`
			} `json:"user"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&in); err != nil {
		return tiktokLive{}, err
	}
	// status 2 = broadcasting; 4 = ended
	out := tiktokLive{Live: in.Data.User.Status == 2 && in.Data.User.RoomID != "" && in.Data.User.RoomID != "0"}
	if out.Live {
		out.RoomID = in.Data.User.RoomID
	}
	return out, nil
}
