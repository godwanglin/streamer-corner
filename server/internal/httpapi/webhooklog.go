package httpapi

import (
	"log"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// webhookLog writes every raw donation callback to data/webhooks.log so the exact payload a
// provider sends can be read back. It is diagnostic: the file holds donor names and messages,
// so it should not be committed or shared.
type webhookLog struct {
	path string
	mu   sync.Mutex
}

const (
	webhookLogMax  = 5 << 20 // past this the file is rotated to webhooks.log.1 (one old file kept)
	webhookLogBody = 4 << 10 // a rejected callback logs at most this much of its body
)

var (
	webhookLogOnce sync.Once
	webhookLogger1 *webhookLog
)

// webhookLogger is one shared logger, so its mutex really serializes the writes.
func (a *API) webhookLogger() *webhookLog {
	webhookLogOnce.Do(func() {
		webhookLogger1 = &webhookLog{path: filepath.Join(a.cfg.DataDir, "webhooks.log")}
	})
	return webhookLogger1
}

// record appends one callback. A failure to write is logged and never fails the request.
// Rejected callbacks (status >= 400) are cut short, and the file never grows past
// webhookLogMax, so junk posted at the webhook URLs cannot fill the disk.
func (l *webhookLog) record(source string, status int, body []byte) {
	if status >= 400 && len(body) > webhookLogBody {
		body = body[:webhookLogBody]
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if st, err := os.Stat(l.path); err == nil && st.Size() > webhookLogMax {
		if err := os.Rename(l.path, l.path+".1"); err != nil {
			log.Printf("webhook log rotate: %v", err)
		}
	}
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		log.Printf("webhook log: %v", err)
		return
	}
	defer f.Close()
	line := time.Now().Format(time.RFC3339) + " " + source + " " + strconv.Itoa(status) + " " + string(body) + "\n"
	if _, err := f.WriteString(line); err != nil {
		log.Printf("webhook log: %v", err)
	}
}
