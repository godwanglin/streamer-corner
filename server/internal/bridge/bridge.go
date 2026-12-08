// Package bridge routes gifts to the game, one route at a time.
//
// MessagingService is the primary route. When it answers 429 the bridge switches
// to the long-poll queue and only retries MessagingService after a cooldown, so the
// two routes are never spent at once. Gifts stay queued until a game server
// confirms them, so nothing is lost while a route is down.
package bridge

import (
	"context"
	"log"
	"sync"
	"time"

	"bloxvacuum-streamerpanel/internal/roblox"
	"bloxvacuum-streamerpanel/internal/store"
)

const (
	routeCooldown    = 30 * time.Second
	dispatchInterval = 1 * time.Second
	pendingLimit     = 100
	maxRetries       = 5 // a gift the route keeps rejecting is parked instead of hammered every second

	// Batching: gifts for one server are held up to batchWindow from the first one
	// so a burst goes out as one request. batchMax gifts go out at once without waiting.
	batchWindow = 800 * time.Millisecond
	batchMax    = 5
)

// route is the single active delivery path. The others stay idle.
const (
	routeMessaging = "messaging"
	routeLongPoll  = "longpoll"
	routeMemory    = "memory"
)

type Bridge struct {
	store     *store.Store
	publisher *roblox.Publisher

	mu        sync.Mutex
	route     string
	until     time.Time
	failures  int                        // consecutive long-poll rounds with no taker
	outageLog time.Time                  // last "route is down" log line
	retries   map[string]int             // failed delivery attempts per gift, so a rejected one is not retried forever
	waiters   map[string][]chan struct{} // jobId -> long-poll waiters
	kick      chan struct{}              // a new gift arrived
}

func New(s *store.Store, p *roblox.Publisher) *Bridge {
	start := routeMessaging
	if p == nil {
		start = routeLongPoll
	}
	b := &Bridge{store: s, publisher: p, route: start, retries: map[string]int{}, waiters: map[string][]chan struct{}{}, kick: make(chan struct{}, 1)}
	go b.loop()
	return b
}

// Route reports the one route that is active right now.
func (b *Bridge) Route() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.route != routeMessaging && time.Now().After(b.until) && b.publisher != nil {
		b.route = routeMessaging
		b.failures = 0
	}
	return b.route
}

// Notify wakes every game server that is waiting on a long-poll.
func (b *Bridge) Notify() {
	b.mu.Lock()
	waiters := b.waiters
	b.waiters = map[string][]chan struct{}{}
	b.mu.Unlock()
	for _, ws := range waiters {
		for _, ch := range ws {
			close(ch)
		}
	}
}

// NotifyJobs wakes only the game servers that have gifts ready, so the others keep
// holding their long-poll instead of re-reading an empty queue.
func (b *Bridge) NotifyJobs(jobIDs []string) {
	b.mu.Lock()
	var chans []chan struct{}
	for _, id := range jobIDs {
		chans = append(chans, b.waiters[id]...)
		delete(b.waiters, id)
	}
	b.mu.Unlock()
	for _, ch := range chans {
		close(ch)
	}
}

// Wait blocks until a gift arrives for jobID, the timeout passes, or the caller goes
// away (ctx). A waiter that was not woken removes itself, so idle long-polls never pile up.
func (b *Bridge) Wait(ctx context.Context, jobID string, timeout time.Duration) bool {
	ch := make(chan struct{})
	b.mu.Lock()
	b.waiters[jobID] = append(b.waiters[jobID], ch)
	b.mu.Unlock()

	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-ch:
		return true
	case <-timer.C:
	case <-ctx.Done():
	}
	b.removeWaiter(jobID, ch)
	return false
}

func (b *Bridge) removeWaiter(jobID string, ch chan struct{}) {
	b.mu.Lock()
	defer b.mu.Unlock()
	list := b.waiters[jobID]
	for i, c := range list {
		if c == ch {
			list = append(list[:i], list[i+1:]...)
			break
		}
	}
	if len(list) == 0 {
		delete(b.waiters, jobID)
	} else {
		b.waiters[jobID] = list
	}
}

// Forget drops the retry counter of a gift that left the queue (acked by the game).
func (b *Bridge) Forget(trxID string) { b.forget(trxID) }

// forget drops the retry counter of a gift that left the queue.
func (b *Bridge) forget(trxID string) {
	b.mu.Lock()
	delete(b.retries, trxID)
	b.mu.Unlock()
}

// Kick tells the dispatcher a gift was queued. It never blocks.
func (b *Bridge) Kick() {
	select {
	case b.kick <- struct{}{}:
	default:
	}
}

// loop runs dispatch on every new gift, when a held batch is due, and once a second
// for retries and route upkeep.
func (b *Bridge) loop() {
	ticker := time.NewTicker(dispatchInterval)
	defer ticker.Stop()
	wake := time.NewTimer(time.Hour)
	defer wake.Stop()
	for {
		tick := false
		select {
		case <-ticker.C:
			tick = true
		case <-b.kick:
		case <-wake.C:
		}
		next := b.dispatch(time.Now(), tick)
		if !wake.Stop() {
			select {
			case <-wake.C:
			default:
			}
		}
		if next.IsZero() {
			wake.Reset(time.Hour)
		} else {
			wake.Reset(max(time.Until(next), time.Millisecond))
		}
	}
}

// group is the queued gifts of one game server and streamer, oldest first.
type group struct {
	jobID string
	gifts []store.Gift
}

// plan picks what to send now: every full batch of batchMax, plus the remainder once
// its oldest gift has waited batchWindow. next is when the earliest held remainder is due.
func plan(gifts []store.Gift, now time.Time) (ready []group, next time.Time) {
	// Keyed by server and streamer, so every gift in a batch is taken by the same game
	// server (a gift with no known server is matched by its user in the game).
	type key struct {
		job  string
		user int64
	}
	var order []key
	byKey := map[key][]store.Gift{}
	for _, g := range gifts {
		k := key{g.JobID, g.UserID}
		if _, ok := byKey[k]; !ok {
			order = append(order, k)
		}
		byKey[k] = append(byKey[k], g)
	}
	for _, k := range order {
		list := byKey[k]
		for len(list) >= batchMax {
			ready = append(ready, group{k.job, list[:batchMax]})
			list = list[batchMax:]
		}
		if len(list) == 0 {
			continue
		}
		due := list[0].ReceivedAt.Add(batchWindow)
		if !now.Before(due) {
			ready = append(ready, group{k.job, list})
		} else if next.IsZero() || due.Before(next) {
			next = due
		}
	}
	return ready, next
}

func (b *Bridge) dispatch(now time.Time, tick bool) time.Time {
	gifts, err := b.store.Pending(pendingLimit)
	if err != nil || len(gifts) == 0 {
		return time.Time{}
	}
	ready, next := plan(gifts, now)
	switch b.Route() {
	case routeMessaging:
		b.send(ready, routeMessaging)
	case routeLongPoll:
		if len(ready) > 0 {
			jobs := make([]string, 0, len(ready))
			for _, grp := range ready {
				if grp.jobID != "" { // a gift for nobody's server is not polled for
					jobs = append(jobs, grp.jobID)
				}
			}
			b.NotifyJobs(jobs) // the game collects them on its poll
		}
		if tick {
			b.watchLongPoll(len(gifts))
		}
	case routeMemory:
		b.send(ready, routeMemory)
	}
	return next
}

func batchGift(g store.Gift) roblox.BatchGift {
	return roblox.BatchGift{
		TrxID: g.TrxID, UserID: g.UserID, Username: g.Username, Sender: g.Sender,
		Gift: g.GiftName, Action: g.Action, Value: g.Value, Coins: g.Coins, Amount: g.Amount,
	}
}

// send delivers each ready group as one (or, if too big, a few) Open Cloud requests.
func (b *Bridge) send(ready []group, route string) {
	if len(ready) == 0 {
		return
	}
	name := map[string]string{routeMessaging: "messaging", routeMemory: "memory store"}[route]
	for _, grp := range ready {
		items := make([]roblox.BatchGift, len(grp.gifts))
		for i, g := range grp.gifts {
			items[i] = batchGift(g)
		}
		for _, batch := range roblox.Split(grp.jobID, items, batchMax) {
			// each request gets its own deadline, so a long round never times out the last ones
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			var res roblox.Result
			if route == routeMessaging {
				res = b.publisher.Publish(ctx, batch)
			} else {
				res = b.publisher.Enqueue(ctx, batch)
			}
			cancel()
			switch {
			case res.Limited && route == routeMessaging:
				b.switchRoute(routeLongPoll)
				log.Printf("messaging kena batas, pindah ke long-poll selama %s", routeCooldown)
				b.Notify()
				return
			case res.Limited:
				log.Printf("memory store kena batas, %d gift tetap mengantre", len(batch.Gifts))
				return
			case res.OK:
				for _, g := range batch.Gifts {
					b.forget(g.TrxID)
					if err := b.store.MarkDelivered(g.TrxID, grp.jobID, route); err != nil {
						log.Printf("mark delivered: %v", err)
					}
				}
			case transient(res.Status):
				// network error, timeout or a Roblox outage: the gifts stay queued and are
				// tried again next round; they only count against maxRetries on a real rejection
				b.noteOutage(name, res.Status, res.Detail)
				return
			default:
				for _, g := range batch.Gifts {
					b.noteFailure(g.TrxID, name, res.Status, res.Detail)
				}
			}
		}
	}
}

// watchLongPoll demotes to the MemoryStore queue when a full cooldown passes
// with gifts waiting and no game server collecting them. Called once a second.
func (b *Bridge) watchLongPoll(waiting int) {
	b.mu.Lock()
	b.failures++
	failed := b.failures
	b.mu.Unlock()
	rounds := int(routeCooldown / dispatchInterval)
	if failed < rounds || b.publisher == nil {
		return
	}
	log.Printf("long-poll tidak diambil, pindah ke memory store (%d gift menunggu)", waiting)
	b.switchRoute(routeMemory)
}

// transient reports whether a failed request may well work on a retry.
func transient(status int) bool {
	return status == 0 || status == 408 || status >= 500
}

// noteOutage logs a transient failure at most once a minute.
func (b *Bridge) noteOutage(route string, status int, detail string) {
	b.mu.Lock()
	quiet := time.Since(b.outageLog) < time.Minute
	if !quiet {
		b.outageLog = time.Now()
	}
	b.mu.Unlock()
	if !quiet {
		log.Printf("%s sedang gangguan (status %d %s), gift tetap mengantre", route, status, detail)
	}
}

// noteFailure counts a rejected delivery and parks the gift once it has failed
// enough times, so one bad response cannot fill the log every second.
func (b *Bridge) noteFailure(trxID, route string, status int, detail string) {
	b.mu.Lock()
	b.retries[trxID]++
	n := b.retries[trxID]
	if n >= maxRetries {
		delete(b.retries, trxID) // parked below; never retried again
	}
	b.mu.Unlock()
	if n == 1 || n == maxRetries {
		log.Printf("%s gagal trx %s (percobaan %d/%d): status %d %s", route, trxID, n, maxRetries, status, detail)
	}
	if n < maxRetries {
		return
	}
	if err := b.store.MarkFailed(trxID, route+"-failed"); err != nil {
		log.Printf("park gift %s: %v", trxID, err)
		return
	}
	log.Printf("trx %s diparkir setelah %d kali gagal lewat %s, tidak dicoba lagi sampai dikirim ulang", trxID, maxRetries, route)
}

func (b *Bridge) switchRoute(route string) {
	b.mu.Lock()
	b.route = route
	b.until = time.Now().Add(routeCooldown)
	b.failures = 0
	b.mu.Unlock()
}
