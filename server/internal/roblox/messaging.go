// Package roblox publishes gift messages to live game servers through Open Cloud.
package roblox

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

const (
	Topic = "BloxGift"
	Queue = "BloxGiftQueue"
)

type Publisher struct {
	apiKey     string
	universeID string
	client     *http.Client
}

func New(apiKey, universeID string) *Publisher {
	return &Publisher{
		apiKey:     apiKey,
		universeID: universeID,
		client:     &http.Client{Timeout: 10 * time.Second},
	}
}

// MaxMessageBytes keeps a published message under MessagingService's 1 kB limit.
const MaxMessageBytes = 1000

// Batch carries up to a few gifts for one game server in a single publish or queue
// item, so a burst of gifts costs one request instead of one each. Keys are short to
// fit more gifts under the 1 kB message limit; the game expands it back (GiftBridge).
type Batch struct {
	V     int         `json:"v"` // format version, 2
	JobID string      `json:"j"` // target server; others ignore it ("" = whichever server has the user)
	Gifts []BatchGift `json:"g"`
}

type BatchGift struct {
	TrxID    string `json:"t"`
	UserID   int64  `json:"u"`
	Username string `json:"n"`
	Sender   string `json:"s,omitempty"`
	Gift     string `json:"g"`
	Action   string `json:"a,omitempty"` // game action picked by the streamer; empty = game default
	Value    int    `json:"v,omitempty"` // amount per gift set by the streamer; 0 = game default
	Coins    int    `json:"c,omitempty"`
	Amount   int    `json:"m"`
}

type Result struct {
	OK      bool
	Status  int
	Limited bool // 429: caller should fall back to the next route
	Detail  string
}

// Enqueue pushes a batch onto the Open Cloud MemoryStore queue, the last-resort
// route used only while both MessagingService and long-polling are unavailable.
func (p *Publisher) Enqueue(ctx context.Context, b Batch) Result {
	// Open Cloud v2 queue item: "data" is the value the game reads back with
	// MemoryStoreQueue:ReadAsync (as a table), "ttl" is how long it waits there.
	body, err := json.Marshal(map[string]any{"data": b, "ttl": "3600s"})
	if err != nil {
		return Result{Detail: err.Error()}
	}
	url := fmt.Sprintf("https://apis.roblox.com/cloud/v2/universes/%s/memory-store/queues/%s/items", p.universeID, Queue)
	return p.post(ctx, url, body)
}

// Publish sends one batch to every live server. Servers whose jobId differs discard it.
func (p *Publisher) Publish(ctx context.Context, b Batch) Result {
	payload, err := json.Marshal(b)
	if err != nil {
		return Result{Detail: err.Error()}
	}
	body, err := json.Marshal(map[string]string{"topic": Topic, "message": string(payload)})
	if err != nil {
		return Result{Detail: err.Error()}
	}
	url := fmt.Sprintf("https://apis.roblox.com/cloud/v2/universes/%s:publishMessage", p.universeID)
	return p.post(ctx, url, body)
}

// Split cuts gifts into batches of at most max gifts whose JSON stays under
// MaxMessageBytes. A single gift that is too big on its own still goes alone.
func Split(jobID string, gifts []BatchGift, max int) []Batch {
	var out []Batch
	for len(gifts) > 0 {
		n := min(max, len(gifts))
		for n > 1 && Size(Batch{V: 2, JobID: jobID, Gifts: gifts[:n]}) > MaxMessageBytes {
			n--
		}
		out = append(out, Batch{V: 2, JobID: jobID, Gifts: gifts[:n:n]})
		gifts = gifts[n:]
	}
	return out
}

// Size is the encoded length of a batch.
func Size(b Batch) int {
	data, err := json.Marshal(b)
	if err != nil {
		return 0
	}
	return len(data)
}

func (p *Publisher) post(ctx context.Context, url string, body []byte) Result {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return Result{Detail: err.Error()}
	}
	req.Header.Set("x-api-key", p.apiKey)
	req.Header.Set("content-type", "application/json")

	res, err := p.client.Do(req)
	if err != nil {
		return Result{Detail: err.Error()}
	}
	defer res.Body.Close()
	respBody, _ := io.ReadAll(io.LimitReader(res.Body, 512))
	return Result{
		OK:      res.StatusCode >= 200 && res.StatusCode < 300,
		Status:  res.StatusCode,
		Limited: res.StatusCode == http.StatusTooManyRequests,
		Detail:  string(respBody),
	}
}
