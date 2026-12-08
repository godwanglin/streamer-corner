package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/ably/ably-go/ably"
)

// sociabuzzAbly watches one Sociabuzz account's Ably channel and republishes its media shares
// onto the overlay bus. Sociabuzz's own webhook only carries the page link; the direct mp4
// address, which is what plays with sound, arrives on this channel instead.
type sociabuzzAbly struct {
	api     *API
	mu      sync.Mutex
	running map[int64]*ablyWatch // account -> its one watcher
}

type ablyWatch struct {
	channel string
	stop    context.CancelFunc
}

func (a *API) ablyWatcher() *sociabuzzAbly {
	return &sociabuzzAbly{api: a, running: map[int64]*ablyWatch{}}
}

// watch makes the account listen to channelID: a changed channel stops the old watcher, and
// a channel moved to another account stops that account's watcher, so one channel only ever
// feeds one account and nothing is left running.
func (s *sociabuzzAbly) watch(accountID int64, channelID string) {
	if channelID == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if w := s.running[accountID]; w != nil {
		if w.channel == channelID {
			return
		}
		w.stop()
		delete(s.running, accountID)
	}
	for id, w := range s.running {
		if w.channel == channelID {
			w.stop()
			delete(s.running, id)
		}
	}
	ctx, stop := context.WithCancel(context.Background())
	w := &ablyWatch{channel: channelID, stop: stop}
	s.running[accountID] = w
	go func() {
		s.run(ctx, accountID, channelID)
		s.mu.Lock()
		if s.running[accountID] == w {
			delete(s.running, accountID)
		}
		s.mu.Unlock()
	}()
}

// sociabuzzShare is one donation message on the channel. The video fields hold a direct mp4
// address; media_share holds a YouTube link when the donor sent one.
type sociabuzzShare struct {
	InvoiceID  string `json:"invoice_id"`
	Amount     int64  `json:"amount"`
	Fullname   string `json:"fullname"`
	Note       string `json:"note"`
	MediaShare string `json:"media_share"`
	TikTok     string `json:"tiktok"`
	Instagram  string `json:"instagram"`
	MaxTime    int    `json:"ms_maxtime"`
	StartFrom  int    `json:"start_from"`
}

// run keeps the channel subscribed until ctx ends, reconnecting with backoff when Ably or
// the Sociabuzz token endpoint fails.
func (s *sociabuzzAbly) run(ctx context.Context, accountID int64, channelID string) {
	backoff := 10 * time.Second
	for ctx.Err() == nil {
		if s.listen(ctx, accountID, channelID) {
			backoff = 10 * time.Second // it was up: start the backoff over
		}
		select {
		case <-ctx.Done():
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, 10*time.Minute)
	}
}

// listen subscribes once and blocks until ctx ends or the connection fails for good.
// It reports whether the subscription came up.
func (s *sociabuzzAbly) listen(ctx context.Context, accountID int64, channelID string) bool {
	client, err := ably.NewRealtime(ably.WithAuthCallback(func(context.Context, ably.TokenParams) (ably.Tokener, error) {
		return s.token(channelID)
	}))
	if err != nil {
		log.Printf("ably: %v", err)
		return false
	}
	defer client.Close()
	channel := client.Channels.Get(channelID)
	if _, err := channel.SubscribeAll(ctx, func(msg *ably.Message) {
		s.onMessage(accountID, msg)
	}); err != nil {
		log.Printf("ably: kanal %s: %v", channelID, err)
		return false
	}
	log.Printf("ably: mendengarkan kanal %s", channelID)
	failed := make(chan struct{}, 1)
	off := client.Connection.On(ably.ConnectionEventFailed, func(ably.ConnectionStateChange) {
		select {
		case failed <- struct{}{}:
		default:
		}
	})
	defer off()
	select {
	case <-ctx.Done():
	case <-failed:
		log.Printf("ably: kanal %s terputus, disambung lagi", channelID)
	}
	return true
}

// token asks Sociabuzz for an Ably token. The token is theirs, so listening rides on the
// channel their own mediashare page already uses.
func (s *sociabuzzAbly) token(channelID string) (*ably.TokenRequest, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	u := "https://sociabuzz.com/pro/ably/auth?clientId=" + url.QueryEscape(channelID+"_mediashare")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<16))
	if err != nil {
		return nil, err
	}
	var tr ably.TokenRequest
	if err := json.Unmarshal(body, &tr); err != nil {
		return nil, err
	}
	return &tr, nil
}

func (s *sociabuzzAbly) onMessage(accountID int64, msg *ably.Message) {
	raw, _ := msg.Data.(string)
	if raw == "" {
		return
	}
	var d sociabuzzShare
	if err := json.Unmarshal([]byte(raw), &d); err != nil || d.InvoiceID == "" {
		return
	}
	if d.Amount < 0 || d.Amount > 1_000_000_000 {
		d.Amount = 0 // the channel is not ours: never trust its numbers
	}
	mediaType, mediaURL := "", ""
	switch {
	case strings.HasPrefix(d.TikTok, "http"):
		mediaType, mediaURL = "video", d.TikTok
	case strings.HasPrefix(d.Instagram, "http"):
		mediaType, mediaURL = "video", d.Instagram
	case d.MediaShare != "":
		mediaType, mediaURL = "youtube", d.MediaShare
	}
	if mediaURL == "" {
		return // a donation without media still arrives through the webhook
	}
	name := strings.TrimSpace(d.Fullname)
	if name == "" {
		name = "Seseorang"
	}
	seconds := d.MaxTime
	if seconds < 1 {
		seconds = 1
	}
	if seconds > 300 {
		seconds = 300
	}
	s.api.publishDonation(accountID, 0, map[string]any{
		"id": "sociabuzz-" + d.InvoiceID, "source": "sociabuzz", "name": name,
		"amount": d.Amount, "message": strings.TrimSpace(d.Note), "at": time.Now().UnixMilli(),
		"mediaType": mediaType, "mediaUrl": mediaURL, "seconds": seconds, "start": d.StartFrom,
	}, false)
}
