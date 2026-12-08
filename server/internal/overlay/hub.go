// Package overlay delivers live events (gifts, layout changes) to the streamers' open
// overlay pages by long-polling.
//
// Each account keeps a short numbered backlog of recent events. A page asks for
// everything after the last number it saw; when there is nothing new the request waits
// until an event arrives or the hold time passes. Every answer is a complete response,
// so proxies that buffer streaming responses (Cloudflare quick tunnels hold an SSE
// stream until it closes) can't delay it.
package overlay

import (
	"encoding/json"
	"sync"
	"time"
)

const (
	backlogSize   = 64              // events kept per account
	backlogMaxAge = 2 * time.Minute // older events are not replayed to a page that comes back
	maxPerAccount = 30              // waiting polls per streamer (all overlays together)
	maxPerOverlay = 10              // the same URL opened in many places
)

// Event is one message to an overlay page. Overlay = 0 goes to every overlay of the account.
type Event struct {
	Type    string `json:"type"` // "gift", "layout", "revoked"
	Overlay int64  `json:"-"`
	Data    any    `json:"data,omitempty"`
}

type stored struct {
	seq     uint64
	overlay int64
	at      time.Time
	data    json.RawMessage
}

type account struct {
	seq     uint64
	backlog []stored
	waiters map[*waiter]struct{}
}

type waiter struct {
	overlay int64
	wake    chan struct{}
}

type Hub struct {
	mu       sync.Mutex
	accounts map[int64]*account
}

func NewHub() *Hub { return &Hub{accounts: map[int64]*account{}} }

func (h *Hub) acc(id int64) *account {
	a := h.accounts[id]
	if a == nil {
		a = &account{waiters: map[*waiter]struct{}{}}
		h.accounts[id] = a
	}
	return a
}

// Publish records an event and wakes the pages waiting for it. It never blocks.
func (h *Hub) Publish(accountID int64, ev Event) {
	if accountID == 0 {
		return
	}
	data, err := json.Marshal(ev)
	if err != nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	a := h.acc(accountID)
	a.seq++
	a.backlog = append(a.backlog, stored{seq: a.seq, overlay: ev.Overlay, at: time.Now(), data: data})
	if len(a.backlog) > backlogSize {
		a.backlog = append(a.backlog[:0], a.backlog[len(a.backlog)-backlogSize:]...)
	}
	for w := range a.waiters {
		if ev.Overlay == 0 || w.overlay == ev.Overlay {
			select {
			case w.wake <- struct{}{}:
			default:
			}
		}
	}
}

// since returns the overlay's events numbered after `after`, and the newest number.
// Caller holds h.mu.
func (a *account) since(overlay int64, after uint64) ([]json.RawMessage, uint64) {
	out := []json.RawMessage{}
	cut := time.Now().Add(-backlogMaxAge)
	for _, e := range a.backlog {
		if e.seq > after && e.at.After(cut) && (e.overlay == 0 || e.overlay == overlay) {
			out = append(out, e.data)
		}
	}
	return out, a.seq
}

// Cursor is the newest event number: a page that just opened starts from here, so it
// doesn't replay gifts that came before it.
func (h *Hub) Cursor(accountID int64) uint64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	if a := h.accounts[accountID]; a != nil {
		return a.seq
	}
	return 0
}

// Poll returns the events after `after`, waiting up to hold for one when there are none.
// done ends the wait early (the page went away). ok is false when too many pages wait.
func (h *Hub) Poll(accountID, overlayID int64, after uint64, hold time.Duration, done <-chan struct{}) (events []json.RawMessage, cursor uint64, ok bool) {
	h.mu.Lock()
	a := h.acc(accountID)
	if after > a.seq {
		after = a.seq // the server restarted and numbering began again
	}
	if events, cursor = a.since(overlayID, after); len(events) > 0 || hold <= 0 {
		h.mu.Unlock()
		return events, cursor, true
	}
	same := 0
	for w := range a.waiters {
		if w.overlay == overlayID {
			same++
		}
	}
	if len(a.waiters) >= maxPerAccount || same >= maxPerOverlay {
		h.mu.Unlock()
		return nil, cursor, false
	}
	w := &waiter{overlay: overlayID, wake: make(chan struct{}, 1)}
	a.waiters[w] = struct{}{}
	h.mu.Unlock()

	timer := time.NewTimer(hold)
	defer timer.Stop()
	select {
	case <-w.wake:
	case <-timer.C:
	case <-done:
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	delete(a.waiters, w)
	events, cursor = a.since(overlayID, after)
	return events, cursor, true
}

// Waiting is the number of polls currently held (for tests).
func (h *Hub) Waiting() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := 0
	for _, a := range h.accounts {
		n += len(a.waiters)
	}
	return n
}
