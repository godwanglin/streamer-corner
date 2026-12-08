package httpapi

import (
	"encoding/json"
	"errors"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Real TikTok gifts from the live reader go to the game through the same queue, rules and
// overlay alerts as every other gift. A combo (a viewer holding Rose) arrives as many
// messages with a growing count; they are gathered and sent as one gift per burst, so a
// Rose x50 costs a few deliveries instead of fifty.

const (
	comboQuiet  = 1500 * time.Millisecond // send a combo once it pauses this long
	comboEvery  = 3 * time.Second         // and at least this often while it keeps going
	comboKeep   = 2 * time.Minute         // remember a finished combo so late repeats are ignored
	ingameEvery = 30 * time.Second        // how often the game presence is checked to start reading
)

type liveGiftMsg struct {
	account int64
	user    string // streamer's TikTok
	line    []byte
}

type liveGiftIn struct {
	UID      string `json:"uid"`
	Handle   string `json:"handle"`
	Name     string `json:"name"`
	GiftID   int64  `json:"giftId"`
	Gift     string `json:"gift"`
	Diamonds int64  `json:"diamonds"`
	Count    int64  `json:"count"`
	Streak   bool   `json:"streak"`
	Done     bool   `json:"done"`
	Group    string `json:"group"`
	Msg      string `json:"msg"`
}

type combo struct {
	account int64
	user    string
	gift    liveGiftIn
	sent    int64 // count already sent to the game
	latest  int64
	pending time.Time // first unsent growth
	last    time.Time
	timer   *time.Timer
}

type giftForwarder struct {
	send   func(account int64, user string, g liveGiftIn, count int64, trx string)
	mu     sync.Mutex
	combos map[string]*combo
}

func (a *API) startGiftForwarding() {
	fw := &giftForwarder{send: a.forwardLiveGift, combos: map[string]*combo{}}
	go func() {
		for m := range a.live.gifts {
			fw.take(m)
		}
	}()
	go fw.sweep()
	go a.watchPlayingStreamers()
}

func (fw *giftForwarder) take(m liveGiftMsg) {
	var g liveGiftIn
	if json.Unmarshal(m.line, &g) != nil || g.Count <= 0 || (g.GiftID == 0 && g.Gift == "") {
		return
	}
	if !g.Streak || g.Group == "" {
		id := g.Msg
		if id == "" {
			id = g.UID + ":" + strconv.FormatInt(g.GiftID, 10) + ":" + strconv.FormatInt(time.Now().UnixNano(), 36)
		}
		fw.send(m.account, m.user, g, g.Count, "tt_"+shorten(id, 40))
		return
	}
	key := strconv.FormatInt(m.account, 10) + ":" + g.UID + ":" + strconv.FormatInt(g.GiftID, 10) + ":" + g.Group
	now := time.Now()
	fw.mu.Lock()
	c := fw.combos[key]
	if c == nil {
		c = &combo{account: m.account, user: m.user, gift: g}
		fw.combos[key] = c
	}
	c.last = now
	if g.Count > c.latest {
		c.latest = g.Count
		c.gift = g
		if c.pending.IsZero() {
			c.pending = now
		}
	}
	due := g.Done || now.Sub(c.pending) >= comboEvery
	if !due && c.latest > c.sent {
		if c.timer != nil {
			c.timer.Stop()
		}
		c.timer = time.AfterFunc(comboQuiet, func() { fw.flush(key) })
	}
	fw.mu.Unlock()
	if due {
		fw.flush(key)
	}
}

func (fw *giftForwarder) flush(key string) {
	fw.mu.Lock()
	c := fw.combos[key]
	if c == nil || c.latest <= c.sent {
		fw.mu.Unlock()
		return
	}
	if c.timer != nil {
		c.timer.Stop()
		c.timer = nil
	}
	n := c.latest - c.sent
	c.sent = c.latest
	c.pending = time.Time{}
	g, account, user := c.gift, c.account, c.user
	// the total so far makes the id: a repeated final message maps to the same gift
	trx := "tt_" + shorten(strings.ReplaceAll(key, ":", "_"), 70) + "_" + strconv.FormatInt(c.latest, 10)
	fw.mu.Unlock()
	fw.send(account, user, g, n, trx)
}

func (fw *giftForwarder) sweep() {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for range t.C {
		fw.mu.Lock()
		var stale []string
		for k, c := range fw.combos {
			if time.Since(c.last) > comboKeep {
				stale = append(stale, k)
			}
		}
		fw.mu.Unlock()
		for _, k := range stale {
			fw.flush(k) // anything still unsent goes out first
			fw.mu.Lock()
			if c := fw.combos[k]; c != nil && time.Since(c.last) > comboKeep {
				delete(fw.combos, k)
			}
			fw.mu.Unlock()
		}
	}
}

func (a *API) forwardLiveGift(accountID int64, tiktok string, g liveGiftIn, count int64, trx string) {
	sender := g.Handle
	if sender == "" {
		sender = g.Name
	}
	amount := int(min(count, 10000))
	_, _, fresh, err := a.queueGift(webhookBody{
		TrxID: trx, TikTok: tiktok, Sender: shorten(sender, 40), GiftID: g.GiftID,
		Gift: shorten(g.Gift, 60), Coins: int(min(g.Diamonds, 1_000_000)), Amount: amount,
	}, accountID, true)
	switch {
	case errors.Is(err, errNotInGame):
		// streamer is not playing: nothing to trigger
	case err != nil:
		log.Printf("gift live: %v", err)
	case fresh:
		a.live.noteForwarded(accountID, int64(amount))
	}
}

// watchPlayingStreamers starts reading the TikTok LIVE of every streamer whose Roblox account
// is in a game server, so gifts reach the game without the panel being open. Reading stops
// by itself (liveIdle) after they leave the game.
func (a *API) watchPlayingStreamers() {
	t := time.NewTicker(ingameEvery)
	defer t.Stop()
	for {
		if ok, _ := a.live.available(); ok {
			servers, err := a.store.FreshPresence(a.cfg.PresenceTTL)
			if err == nil {
				seen := map[int64]bool{}
				for _, p := range servers {
					if p.UserID == 0 || seen[p.UserID] {
						continue
					}
					seen[p.UserID] = true
					acc, err := a.store.AccountForUser(p.UserID)
					if err != nil || acc == 0 {
						continue
					}
					link, ok, err := a.store.LinkForAccount(acc)
					if err != nil || !ok {
						continue
					}
					if user := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(link.TikTokUsername), "@")); user != "" {
						a.live.touch(acc, user)
					}
				}
			}
		}
		<-t.C
	}
}
