package overlay

import (
	"strings"
	"sync"
	"testing"
	"time"
)

// A waiting poll wakes as soon as a gift for its overlay arrives.
func TestPollWakesOnPublish(t *testing.T) {
	h := NewHub()
	start := h.Cursor(1)
	got := make(chan int)
	go func() {
		ev, _, _ := h.Poll(1, 10, start, 5*time.Second, nil)
		got <- len(ev)
	}()
	time.Sleep(30 * time.Millisecond)
	h.Publish(1, Event{Type: "gift"})
	select {
	case n := <-got:
		if n != 1 {
			t.Fatalf("got %d events", n)
		}
	case <-time.After(time.Second):
		t.Fatal("poll was not woken")
	}
}

// Events go to the right account and overlay, and none are lost between polls.
func TestPollRoutingAndBacklog(t *testing.T) {
	h := NewHub()
	h.Publish(1, Event{Type: "gift"})
	h.Publish(1, Event{Type: "layout", Overlay: 11})
	h.Publish(2, Event{Type: "gift"})
	ev, cur, _ := h.Poll(1, 10, 0, 0, nil)
	if len(ev) != 1 || cur != 2 {
		t.Fatalf("overlay 10: %d events, cursor %d", len(ev), cur)
	}
	ev, _, _ = h.Poll(1, 11, 0, 0, nil)
	if len(ev) != 2 || !strings.Contains(string(ev[1]), "layout") {
		t.Fatalf("overlay 11: %d events", len(ev))
	}
	ev, _, _ = h.Poll(1, 11, cur, 0, nil)
	if len(ev) != 0 {
		t.Fatal("replayed events already seen")
	}
	for i := 0; i < backlogSize*3; i++ {
		h.Publish(3, Event{Type: "gift"})
	}
	if n := len(h.accounts[3].backlog); n != backlogSize {
		t.Fatalf("backlog %d", n)
	}
}

// Polls that time out or whose caller leaves don't stay registered.
func TestPollCleansUp(t *testing.T) {
	h := NewHub()
	var wg sync.WaitGroup
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			done := make(chan struct{})
			if i%2 == 0 {
				close(done)
			}
			h.Poll(5, int64(i%3), 0, 20*time.Millisecond, done)
		}(i)
	}
	wg.Wait()
	if n := h.Waiting(); n != 0 {
		t.Fatalf("waiters left: %d", n)
	}
}

func TestPollLimits(t *testing.T) {
	h := NewHub()
	stop := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < maxPerOverlay; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); h.Poll(1, 5, 0, time.Minute, stop) }()
	}
	for h.Waiting() < maxPerOverlay {
		time.Sleep(5 * time.Millisecond)
	}
	if _, _, ok := h.Poll(1, 5, 0, time.Minute, stop); ok {
		t.Fatal("per-overlay limit not applied")
	}
	close(stop)
	wg.Wait()
}
