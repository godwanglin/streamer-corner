package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"bloxvacuum-streamerpanel/internal/store"
)

// Live comments, gifts and likes from the streamer's TikTok LIVE, for the panel's "Live" page.
// A small Node process (../livebridge) reads TikTok; this side starts it on demand, keeps the
// last events of each account in memory only, and stops watching an account a little after
// nobody has the page open. Nothing here is written to disk.

const (
	liveKeep      = 300              // events kept per account
	liveIdle      = 10 * time.Minute // stop watching this long after the last panel poll
	liveWaitMax   = 18 * time.Second // long-poll hold, below the server's write timeout
	liveRestartIn = 5 * time.Second
)

type liveEvent struct {
	seq  int64
	key  string // combo gifts: one entry per streak, updated in place
	data json.RawMessage
}

type liveFeed struct {
	user       string
	logged     string // last reader state (and room) written to the log (see logLiveState)
	lastEvent  int64  // unix ms of the last comment, gift, tap, ... from TikTok
	state      string // connecting | live | offline | error | stopped
	detail     string
	since      int64
	seq        int64
	events     []liveEvent
	viewers    int64
	likes      int64
	diamonds   int64
	gifts      int64
	comments   int64
	forwarded  int64 // gifts sent on to the game
	lastViewer time.Time
	combo      map[string]int64 // combo gift streak -> count already added to the totals
	tappers    map[string]*liveTapper
	room       string        // TikTok room of the broadcast being counted
	epoch      int64         // changes when the feed starts over, so the page knows to re-read
	wake       chan struct{} // closed and replaced on every change
}

type liveTapper struct {
	UID    string `json:"uid"`
	Name   string `json:"name"`
	Handle string `json:"handle"`
	Avatar string `json:"avatar"`
	Count  int64  `json:"count"`
}

type liveHub struct {
	mu       sync.Mutex
	dir      string
	node     string
	cmd      *exec.Cmd
	stdin    io.WriteCloser
	feeds    map[int64]*liveFeed
	lastErr  string
	blocked  int64            // unix ms until which connecting is paused (TikTok block or sign quota)
	pause    string           // "blocked" or "limited"
	signKey  string           // optional Euler Stream key (EULER_API_KEY)
	gifts    chan liveGiftMsg // every gift, for the game
	comments chan commentMsg  // every comment, for comment TTS
	triggers chan triggerMsg  // follows, shares, taps, ... for the live triggers
	logs     chan liveLogMsg  // reader history, for /admin/live-logs
}

func newLiveHub() *liveHub {
	h := &liveHub{feeds: map[int64]*liveFeed{}, gifts: make(chan liveGiftMsg, 2048), comments: make(chan commentMsg, 512), triggers: make(chan triggerMsg, 1024), logs: make(chan liveLogMsg, 256)}
	h.dir = os.Getenv("LIVEBRIDGE_DIR")
	if h.dir == "" {
		h.dir = filepath.Join("..", "livebridge")
	}
	h.signKey = strings.TrimSpace(os.Getenv("EULER_API_KEY"))
	if p, err := exec.LookPath("node"); err == nil {
		h.node = p
	}
	go h.janitor()
	return h
}

// available says whether the reader can run at all, and why not.
func (h *liveHub) available() (bool, string) {
	if h.node == "" {
		return false, "Node.js belum terpasang di server"
	}
	if _, err := os.Stat(filepath.Join(h.dir, "node_modules", "tiktok-live-connector")); err != nil {
		return false, "folder livebridge belum di-install (npm install)"
	}
	return true, ""
}

// noteForwarded counts gifts that went on to the game, for the panel.
func (h *liveHub) noteForwarded(accountID, n int64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if f := h.feeds[accountID]; f != nil {
		f.forwarded += n
		f.changed()
	}
}

// reset forgets the previous broadcast.
func (f *liveFeed) reset() {
	f.seq, f.events, f.combo, f.tappers = 0, nil, nil, nil
	f.viewers, f.likes, f.diamonds, f.gifts, f.comments, f.since, f.forwarded = 0, 0, 0, 0, 0, 0, 0
	f.epoch = time.Now().UnixMilli()
}

// addTapper adds to one viewer's like count, for the "most taps" board.
func (f *liveFeed) addTapper(line []byte, uid string, n int64) {
	if uid == "" || n <= 0 {
		return
	}
	if f.tappers == nil {
		f.tappers = map[string]*liveTapper{}
	}
	t := f.tappers[uid]
	if t == nil {
		var who struct {
			Name   string `json:"name"`
			Handle string `json:"handle"`
			Avatar string `json:"avatar"`
		}
		_ = json.Unmarshal(line, &who)
		// bounded: past 3000 viewers keep only the best half
		if len(f.tappers) >= 3000 {
			keep := f.topTappers(1500)
			f.tappers = make(map[string]*liveTapper, len(keep)+1)
			for i := range keep {
				f.tappers[keep[i].UID] = &keep[i]
			}
		}
		t = &liveTapper{UID: uid, Name: who.Name, Handle: who.Handle, Avatar: who.Avatar}
		f.tappers[uid] = t
	}
	t.Count += n
}

func (f *liveFeed) topTappers(n int) []liveTapper {
	all := make([]liveTapper, 0, len(f.tappers))
	for _, t := range f.tappers {
		all = append(all, *t)
	}
	sort.Slice(all, func(i, j int) bool { return all[i].Count > all[j].Count })
	if len(all) > n {
		all = all[:n]
	}
	return all
}

func (f *liveFeed) changed() {
	close(f.wake)
	f.wake = make(chan struct{})
}

// send writes one command to the Node process, starting it when needed. Caller holds h.mu.
func (h *liveHub) send(cmd map[string]any) {
	if h.stdin == nil && !h.start() {
		return
	}
	line, _ := json.Marshal(cmd)
	if _, err := h.stdin.Write(append(line, '\n')); err != nil {
		log.Printf("livebridge: %v", err)
	}
}

// start launches the Node process. Caller holds h.mu.
func (h *liveHub) start() bool {
	if ok, why := h.available(); !ok {
		h.lastErr = why
		return false
	}
	cmd := exec.Command(h.node, "index.mjs")
	cmd.Dir = h.dir
	// a block outlives the Node process, which stops whenever nobody has the page open
	cmd.Env = append(liveEnv(), "LIVEBRIDGE_BLOCKED_UNTIL="+strconv.FormatInt(h.blocked, 10), "LIVEBRIDGE_PAUSE_REASON="+h.pause)
	if h.signKey != "" {
		cmd.Env = append(cmd.Env, "LIVEBRIDGE_SIGN_KEY="+h.signKey)
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		h.lastErr = err.Error()
		return false
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		h.lastErr = err.Error()
		return false
	}
	cmd.Stderr = &prefixWriter{prefix: "livebridge: "}
	if err := cmd.Start(); err != nil {
		h.lastErr = err.Error()
		log.Printf("livebridge start: %v", err)
		return false
	}
	h.cmd, h.stdin, h.lastErr = cmd, stdin, ""
	log.Printf("livebridge jalan (pid %d)", cmd.Process.Pid)
	go h.read(cmd, stdout)
	return true
}

func (h *liveHub) read(cmd *exec.Cmd, stdout io.Reader) {
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 64<<10), 256<<10)
	for sc.Scan() {
		h.handle(sc.Bytes())
	}
	if sc.Err() != nil {
		// stdout is no longer drained (e.g. an oversized line): Node would block on its next
		// write and Wait would never return, so stop it and let the restart below take over
		log.Printf("livebridge: %v", sc.Err())
		_ = cmd.Process.Kill()
	}
	err := cmd.Wait()
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.cmd != cmd {
		return // stopped on purpose and maybe already replaced
	}
	h.cmd, h.stdin = nil, nil
	if len(h.feeds) == 0 {
		return
	}
	log.Printf("livebridge berhenti (%v), jalan lagi dalam %s", err, liveRestartIn)
	for id, f := range h.feeds {
		f.state, f.detail = "error", "pembaca live dimulai ulang"
		h.logState(id, f, f.state, f.detail)
		f.changed()
	}
	time.AfterFunc(liveRestartIn, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.cmd != nil {
			return
		}
		for id, f := range h.feeds {
			h.send(map[string]any{"op": "watch", "account": id, "user": f.user})
		}
	})
}

func (h *liveHub) handle(line []byte) {
	var head struct {
		Account  int64  `json:"account"`
		Type     string `json:"type"`
		State    string `json:"state"`
		Detail   string `json:"detail"`
		Viewers  int64  `json:"viewers"`
		Count    int64  `json:"count"`
		Total    int64  `json:"total"`
		Diamonds int64  `json:"diamonds"`
		Streak   bool   `json:"streak"`
		Done     bool   `json:"done"`
		UID      string `json:"uid"`
		GiftID   int64  `json:"giftId"`
		Group    string `json:"group"`
	}
	if err := json.Unmarshal(line, &head); err != nil || head.Account == 0 {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feeds[head.Account]
	if f == nil {
		return // unwatched meanwhile
	}
	switch head.Type {
	case "follow", "share", "like", "chat", "join", "subscribe", "emote", "viewers":
		select {
		case h.triggers <- triggerMsg{account: head.Account, user: f.user, room: f.room, kind: head.Type, line: append([]byte(nil), line...)}:
		default: // the triggers are behind: this one is skipped
		}
	}
	if head.Type != "status" && head.Type != "note" {
		f.lastEvent = time.Now().UnixMilli()
	}
	switch head.Type {
	case "join", "subscribe", "emote":
		return // only for the triggers, not the panel's feed
	case "note":
		// something the reader did on its own (e.g. moved to a new room): history only
		h.logState(head.Account, f, "info", head.Detail)
		return
	case "status":
		if head.State == "live" {
			// a new broadcast starts the counts over; a reconnect to the same one keeps them
			if f.room != "" && head.Detail != "" && head.Detail != f.room {
				f.reset()
			}
			if head.Detail != "" {
				f.room = head.Detail
			}
			if f.since == 0 {
				f.since = time.Now().UnixMilli()
			}
		}
		h.logState(head.Account, f, head.State, head.Detail)
		f.state, f.detail = head.State, shorten(head.Detail, 200)
		if head.State == "blocked" || head.State == "limited" {
			if until, err := strconv.ParseInt(head.Detail, 10, 64); err == nil && until >= h.blocked {
				h.blocked, h.pause = until, head.State
			}
		}
		f.changed()
		return
	case "viewers":
		f.viewers = head.Viewers
		f.changed()
		return
	case "chat":
		f.comments++
		select {
		case h.comments <- commentMsg{account: head.Account, user: f.user, line: append([]byte(nil), line...)}:
		default: // comment TTS is behind; this one is simply not read
		}
	case "like":
		f.addTapper(line, head.UID, head.Count)
		if head.Total > f.likes {
			f.likes = head.Total
		} else {
			f.likes += head.Count
		}
	case "gift":
		select {
		case h.gifts <- liveGiftMsg{account: head.Account, user: f.user, line: append([]byte(nil), line...)}:
		default:
			log.Printf("livebridge: antrean gift penuh, gift dilewati")
		}
		// A combo arrives many times with a growing count, and its final "done" message is
		// often never sent, so add only the growth of each streak, as it happens.
		added := head.Count
		if head.Streak && head.Group != "" {
			key := head.UID + ":" + strconv.FormatInt(head.GiftID, 10) + ":" + head.Group
			if f.combo == nil {
				f.combo = map[string]int64{}
			} else if len(f.combo) > 2000 {
				// keep it bounded without re-counting streaks still running: drop half, never this one
				n := 0
				for k := range f.combo {
					if k != key && n%2 == 0 {
						delete(f.combo, k)
					}
					n++
				}
			}
			added = max(0, head.Count-f.combo[key])
			// kept after "done" too, so a repeated final message is not counted twice
			f.combo[key] = max(head.Count, f.combo[key])
		}
		f.gifts += added
		f.diamonds += added * head.Diamonds
	case "follow", "share":
	default:
		return
	}
	// drop the routing field; the panel gets the rest as is
	var m map[string]any
	if json.Unmarshal(line, &m) != nil {
		return
	}
	delete(m, "account")
	f.seq++
	m["seq"] = f.seq
	data, _ := json.Marshal(m)
	ev := liveEvent{seq: f.seq, data: data}
	if head.Type == "gift" && head.Streak && head.Group != "" {
		ev.key = head.UID + ":" + strconv.FormatInt(head.GiftID, 10) + ":" + head.Group
		for i := range f.events {
			if f.events[i].key == ev.key {
				f.events = append(f.events[:i], f.events[i+1:]...)
				break
			}
		}
	}
	f.events = append(f.events, ev)
	if len(f.events) > liveKeep {
		f.events = append([]liveEvent(nil), f.events[len(f.events)-liveKeep:]...)
	}
	f.changed()
}

// touch marks that the account's panel is open, watching its TikTok when not yet.
func (h *liveHub) touch(accountID int64, user string) *liveFeed {
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feeds[accountID]
	if f != nil && f.user != user {
		h.send(map[string]any{"op": "unwatch", "account": accountID})
		delete(h.feeds, accountID)
		f.state = "stopped"
		f.changed() // wake pollers still waiting on the old feed
		f = nil
	}
	if f == nil {
		f = &liveFeed{user: user, state: "connecting", wake: make(chan struct{}), epoch: time.Now().UnixMilli()}
		h.feeds[accountID] = f
		h.send(map[string]any{"op": "watch", "account": accountID, "user": user})
		if h.stdin == nil {
			f.state, f.detail = "error", h.lastErr
		}
	} else if h.stdin == nil && h.cmd == nil && f.state == "error" {
		// the reader could not start last time; try again on this poll
		h.send(map[string]any{"op": "watch", "account": accountID, "user": user})
	}
	f.lastViewer = time.Now()
	return f
}

func (h *liveHub) janitor() {
	t := time.NewTicker(20 * time.Second)
	defer t.Stop()
	for range t.C {
		h.mu.Lock()
		for id, f := range h.feeds {
			if time.Since(f.lastViewer) > liveIdle {
				h.send(map[string]any{"op": "unwatch", "account": id})
				f.state = "stopped"
				h.logState(id, f, "stopped", "")
				f.changed()
				delete(h.feeds, id)
			}
		}
		// nobody watching: let Node go, it is started again on the next open page
		if len(h.feeds) == 0 && h.stdin != nil {
			h.stdin.Close() // Node exits by itself when stdin closes
			if c := h.cmd; c != nil && c.Process != nil {
				// a hung Node never reads stdin: make sure it is gone
				time.AfterFunc(5*time.Second, func() { _ = c.Process.Kill() })
			}
			h.cmd, h.stdin = nil, nil
		}
		h.mu.Unlock()
	}
}

type liveSnapshot struct {
	State    string            `json:"state"`
	Detail   string            `json:"detail,omitempty"`
	User     string            `json:"user"`
	Since    int64             `json:"since,omitempty"`
	Seq      int64             `json:"seq"`
	Viewers  int64             `json:"viewers"`
	Likes    int64             `json:"likes"`
	Diamonds int64             `json:"diamonds"`
	Gifts    int64             `json:"gifts"`
	Comments int64             `json:"comments"`
	Epoch    int64             `json:"epoch"`
	Sent     int64             `json:"sent"`
	InGame   bool              `json:"inGame"` // gifts go on to the game only while this is true
	Top      []liveTapper      `json:"top"`
	Events   []json.RawMessage `json:"events"`
}

func (h *liveHub) snapshot(f *liveFeed, after int64) (liveSnapshot, chan struct{}) {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := liveSnapshot{
		State: f.state, Detail: f.detail, User: f.user, Since: f.since, Seq: f.seq,
		Viewers: f.viewers, Likes: f.likes, Diamonds: f.diamonds, Gifts: f.gifts, Comments: f.comments,
		Epoch: f.epoch, Top: f.topTappers(10), Sent: f.forwarded,
		Events: []json.RawMessage{},
	}
	for _, e := range f.events {
		if e.seq > after {
			s.Events = append(s.Events, e.data)
		}
	}
	return s, f.wake
}

// streamerLive: GET /api/streamer/live?after=<seq>&wait=1. With wait it holds the request
// until something new arrives (or ~18 s), so the page updates without hammering the server.
func (a *API) streamerLive(w http.ResponseWriter, r *http.Request, acc store.Account) {
	if ok, why := a.live.available(); !ok {
		writeJSON(w, http.StatusOK, map[string]any{"state": "unavailable", "detail": why, "events": []any{}})
		return
	}
	link, ok, err := a.store.LinkForAccount(acc.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal membaca")
		return
	}
	user := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(link.TikTokUsername), "@"))
	if !ok || user == "" {
		writeJSON(w, http.StatusOK, map[string]any{"state": "nolink", "events": []any{}})
		return
	}
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	f := a.live.touch(acc.ID, user)
	snap, wake := a.live.snapshot(f, after)
	if r.URL.Query().Get("wait") == "1" && len(snap.Events) == 0 && snap.Seq <= after {
		ctx, cancel := context.WithTimeout(r.Context(), liveWaitMax)
		defer cancel()
		select {
		case <-wake:
			snap, _ = a.live.snapshot(f, after)
		case <-ctx.Done():
			if errors.Is(r.Context().Err(), context.Canceled) {
				return
			}
			snap, _ = a.live.snapshot(f, after)
		}
	}
	if link.UserID != 0 {
		_, snap.InGame, _ = a.store.PresenceFor(link.UserID, a.cfg.PresenceTTL)
	}
	writeJSON(w, http.StatusOK, snap)
}

// liveEnv is the server's environment without its secrets: the reader needs none of them.
func liveEnv() []string {
	out := []string{}
	for _, kv := range os.Environ() {
		name := strings.ToUpper(kv[:max(0, strings.IndexByte(kv, '='))])
		if strings.Contains(name, "KEY") || strings.Contains(name, "SECRET") || strings.Contains(name, "TOKEN") ||
			strings.Contains(name, "PASSWORD") || strings.HasSuffix(name, "_CODE") {
			continue
		}
		out = append(out, kv)
	}
	return out
}

// prefixWriter sends the Node process's diagnostics to the server log, line by line.
type prefixWriter struct {
	prefix string
	buf    []byte
}

func (p *prefixWriter) Write(b []byte) (int, error) {
	p.buf = append(p.buf, b...)
	for {
		i := bytes.IndexByte(p.buf, '\n')
		if i < 0 {
			break
		}
		log.Print(p.prefix + strings.TrimSpace(string(p.buf[:i])))
		p.buf = p.buf[i+1:]
	}
	if len(p.buf) > 4096 {
		p.buf = p.buf[:0]
	}
	return len(b), nil
}

type liveLogMsg = store.LiveLog

// logState records a reader state change: in the server log and, for the admin page, in the
// history (written by a goroutine, see startLiveLog). Call with h.mu held.
func (h *liveHub) logState(account int64, f *liveFeed, state, detail string) {
	var e *liveLogMsg
	f.logged, e = logLiveState(account, f.user, f.logged, state, detail)
	if e == nil {
		return
	}
	select {
	case h.logs <- *e:
	default: // the history is behind: the server log still has it
	}
}

// logLiveState writes a reader's state to the server log when it really changes (live, not live,
// error, blocked, or live in another room), so a streamer's "my live is not read" can be traced
// afterwards. "connecting" is skipped (it comes before every look). Only the account number and
// the last digits of the room go in: never the TikTok name, viewers or comments. It returns the
// state now on record and the entry written (nil when nothing changed).
func logLiveState(account int64, user, logged, state, detail string) (string, *liveLogMsg) {
	if state == "connecting" {
		return logged, nil
	}
	room := ""
	if state == "live" {
		room = roomTail(detail)
	}
	key := state + ":" + room
	if state != "info" && key == logged {
		return logged, nil
	}
	note := ""
	switch state {
	case "live":
		note = "membaca live"
	case "offline":
		note = "tidak sedang live"
		if detail != "" {
			note = shorten(detail, 60)
		}
	case "stopped":
		note = "berhenti dibaca (panel/game tidak membuka)"
	case "blocked", "limited":
		if ms, err := strconv.ParseInt(detail, 10, 64); err == nil {
			note = "jeda sampai " + time.UnixMilli(ms).Format("15:04")
		}
	case "error", "info":
		d := reAtName.ReplaceAllString(detail, "<akun>")
		if user != "" {
			d = strings.ReplaceAll(d, user, "<akun>")
		}
		note = shorten(d, 160)
	}
	if room != "" {
		log.Printf("live akun %d: %s (%s, room ...%s)", account, state, note, room)
	} else {
		log.Printf("live akun %d: %s (%s)", account, state, note)
	}
	if state == "info" {
		key = logged // a note is not a state
	}
	return key, &liveLogMsg{At: time.Now().UnixMilli(), AccountID: account, State: state, Note: note, Room: room}
}

// roomTail keeps the last 6 digits of a TikTok room id: enough to tell two broadcasts apart.
func roomTail(id string) string {
	id = strings.TrimSpace(id)
	for _, c := range id {
		if c < '0' || c > '9' {
			return ""
		}
	}
	if len(id) > 6 {
		id = id[len(id)-6:]
	}
	return id
}

var reAtName = regexp.MustCompile(`@[A-Za-z0-9._]+`)
