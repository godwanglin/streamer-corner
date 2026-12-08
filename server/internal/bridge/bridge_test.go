package bridge

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"bloxvacuum-streamerpanel/internal/roblox"
	"bloxvacuum-streamerpanel/internal/store"
)

func newTestBridge() *Bridge {
	return &Bridge{retries: map[string]int{}, waiters: map[string][]chan struct{}{}}
}

// Long-polls that time out or are cancelled must not stay in the waiters map.
func TestWaitCleansUpAfterTimeoutAndCancel(t *testing.T) {
	b := newTestBridge()
	var wg sync.WaitGroup
	for i := 0; i < 200; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ctx, cancel := context.WithCancel(context.Background())
			if i%2 == 0 {
				cancel() // caller went away
			}
			b.Wait(ctx, "job-a", 20*time.Millisecond)
			cancel()
		}(i)
	}
	wg.Wait()
	if n := len(b.waiters); n != 0 {
		t.Fatalf("waiters left behind: %d jobs", n)
	}
}

// A woken waiter returns true and the map is empty afterwards.
func TestNotifyWakesWaiter(t *testing.T) {
	b := newTestBridge()
	done := make(chan bool)
	go func() { done <- b.Wait(context.Background(), "job-b", time.Second) }()
	time.Sleep(20 * time.Millisecond)
	b.Notify()
	if !<-done {
		t.Fatal("waiter was not woken")
	}
	if n := len(b.waiters); n != 0 {
		t.Fatalf("waiters left behind: %d", n)
	}
}

func gifts(job string, start time.Time, n int, gap time.Duration) []store.Gift {
	out := make([]store.Gift, n)
	for i := range out {
		out[i] = store.Gift{TrxID: fmt.Sprintf("%s-%d", job, i), JobID: job, ReceivedAt: start.Add(time.Duration(i) * gap)}
	}
	return out
}

// A fresh gift is held; it goes out once the first one has waited the window.
func TestPlanHoldsUntilWindow(t *testing.T) {
	t0 := time.Now()
	in := gifts("a", t0, 3, 100*time.Millisecond)
	ready, next := plan(in, t0.Add(300*time.Millisecond))
	if len(ready) != 0 || !next.Equal(t0.Add(batchWindow)) {
		t.Fatalf("held: ready=%d next=%v", len(ready), next.Sub(t0))
	}
	ready, next = plan(in, t0.Add(batchWindow))
	if len(ready) != 1 || len(ready[0].gifts) != 3 || !next.IsZero() {
		t.Fatalf("due: ready=%v next=%v", ready, next)
	}
}

// Five gifts go out at once without waiting; the sixth waits for its own window.
func TestPlanFlushesFullBatches(t *testing.T) {
	t0 := time.Now()
	in := gifts("a", t0, 12, 10*time.Millisecond)
	ready, next := plan(in, t0.Add(150*time.Millisecond))
	if len(ready) != 2 || len(ready[0].gifts) != batchMax || len(ready[1].gifts) != batchMax {
		t.Fatalf("want two full batches, got %d", len(ready))
	}
	if ready[0].gifts[0].TrxID != "a-0" || ready[1].gifts[0].TrxID != "a-5" {
		t.Fatal("batches out of order")
	}
	if !next.Equal(t0.Add(100*time.Millisecond + batchWindow)) {
		t.Fatalf("remainder due at %v", next.Sub(t0))
	}
}

// Gifts for different servers never share a batch.
func TestPlanGroupsByServer(t *testing.T) {
	t0 := time.Now()
	in := append(gifts("a", t0, 2, 0), gifts("b", t0, 2, 0)...)
	ready, _ := plan(in, t0.Add(time.Second))
	if len(ready) != 2 || ready[0].jobID != "a" || ready[1].jobID != "b" {
		t.Fatalf("groups: %+v", ready)
	}
}

// Long names must not push a message over MessagingService's 1 kB limit.
func TestSplitKeepsUnderLimit(t *testing.T) {
	long := strings.Repeat("x", 200)
	items := make([]roblox.BatchGift, 5)
	for i := range items {
		items[i] = roblox.BatchGift{TrxID: fmt.Sprint(i), Username: long, Sender: long, Gift: "Rose", Amount: 1}
	}
	batches := roblox.Split("job", items, batchMax)
	total := 0
	for _, b := range batches {
		if roblox.Size(b) > roblox.MaxMessageBytes {
			t.Fatalf("batch of %d is %d bytes", len(b.Gifts), roblox.Size(b))
		}
		total += len(b.Gifts)
	}
	if total != 5 || len(batches) < 2 {
		t.Fatalf("split into %d batches, %d gifts", len(batches), total)
	}
	short := make([]roblox.BatchGift, 5)
	for i := range short {
		short[i] = roblox.BatchGift{TrxID: "0123456789abcdef0123456789abcdef", UserID: 123456789, Username: "streamer_name", Sender: "viewer_name_long", Gift: "Rose", Action: "Kotoran", Value: 5000, Coins: 1, Amount: 1}
	}
	if b := roblox.Split("00000000-0000-0000-0000-000000000000", short, batchMax); len(b) != 1 {
		t.Fatalf("five normal gifts should fit one message, got %d (%d bytes)", len(b), roblox.Size(roblox.Batch{V: 2, Gifts: short}))
	}
}
