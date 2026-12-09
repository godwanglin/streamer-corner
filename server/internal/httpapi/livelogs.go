package httpapi

import (
	"log"
	"net/http"
	"sort"
	"strconv"
	"time"
)

// The admin page /admin/live-logs: every account's live reader right now, and its history.

func (a *API) startLiveLog() {
	go func() {
		for e := range a.live.logs {
			if err := a.store.AddLiveLog(e); err != nil {
				log.Printf("riwayat live: %v", err)
			}
		}
	}()
}

type liveReaderRow struct {
	Account   int64  `json:"account"`
	Name      string `json:"name"`
	State     string `json:"state"`
	Room      string `json:"room"`
	Since     int64  `json:"since,omitempty"`
	LastEvent int64  `json:"lastEvent,omitempty"`
	Viewers   int64  `json:"viewers"`
	Gifts     int64  `json:"gifts"`
	Sent      int64  `json:"sent"`
	Watched   int64  `json:"watched"` // unix ms of the last panel/game poll keeping it read
}

// adminLiveLogs: GET /api/admin/live-logs?account=<id>&before=<log id>
func (a *API) adminLiveLogs(w http.ResponseWriter, r *http.Request) {
	account, _ := strconv.ParseInt(r.URL.Query().Get("account"), 10, 64)
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	logs, err := a.store.LiveLogs(account, before, 200)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal membaca riwayat")
		return
	}
	names, _ := a.store.AccountNames()

	h := a.live
	h.mu.Lock()
	readers := []liveReaderRow{}
	for id, f := range h.feeds {
		readers = append(readers, liveReaderRow{
			Account: id, Name: names[id], State: f.state, Room: roomTail(f.room), Since: f.since,
			LastEvent: f.lastEvent, Viewers: f.viewers, Gifts: f.gifts, Sent: f.forwarded,
			Watched: f.lastViewer.UnixMilli(),
		})
	}
	running := h.stdin != nil
	blocked, pause := h.blocked, h.pause
	h.mu.Unlock()
	sort.Slice(readers, func(i, j int) bool { return readers[i].Account < readers[j].Account })
	if blocked < time.Now().UnixMilli() {
		blocked, pause = 0, ""
	}
	ok, why := h.available()
	writeJSON(w, http.StatusOK, map[string]any{
		"available": ok, "why": why, "running": running, "blockedUntil": blocked, "pause": pause,
		"readers": readers, "logs": logs, "now": time.Now().UnixMilli(),
	})
}
