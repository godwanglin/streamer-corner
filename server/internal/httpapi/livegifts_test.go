package httpapi

import (
	"fmt"
	"sync"
	"testing"
	"time"
)

type sent struct {
	n   int64
	trx string
}

func newTestForwarder() (*giftForwarder, func() []sent) {
	var mu sync.Mutex
	var out []sent
	fw := &giftForwarder{combos: map[string]*combo{}}
	fw.send = func(_ int64, _ string, _ liveGiftIn, n int64, trx string) {
		mu.Lock()
		out = append(out, sent{n, trx})
		mu.Unlock()
	}
	return fw, func() []sent {
		mu.Lock()
		defer mu.Unlock()
		return append([]sent(nil), out...)
	}
}

func gift(count int, done bool) liveGiftMsg {
	return liveGiftMsg{account: 1, user: "s", line: []byte(fmt.Sprintf(
		`{"uid":"u1","giftId":5655,"gift":"Rose","diamonds":1,"count":%d,"streak":true,"done":%v,"group":"g1"}`, count, done))}
}

func TestComboSentOnceWhenDone(t *testing.T) {
	fw, got := newTestForwarder()
	for _, c := range []int{1, 2, 5, 9} {
		fw.take(gift(c, false))
	}
	fw.take(gift(12, true))
	fw.take(gift(12, true)) // repeated final message
	s := got()
	if len(s) != 1 || s[0].n != 12 {
		t.Fatalf("got %+v, want one gift of 12", s)
	}
}

func TestComboSentAfterPauseWithoutDone(t *testing.T) {
	fw, got := newTestForwarder()
	fw.take(gift(3, false))
	fw.take(gift(7, false))
	time.Sleep(comboQuiet + 300*time.Millisecond)
	fw.take(gift(10, false))
	time.Sleep(comboQuiet + 300*time.Millisecond)
	s := got()
	if len(s) != 2 || s[0].n != 7 || s[1].n != 3 || s[0].trx == s[1].trx {
		t.Fatalf("got %+v, want 7 then 3 with different ids", s)
	}
}

func TestSingleGiftUsesMessageID(t *testing.T) {
	fw, got := newTestForwarder()
	m := liveGiftMsg{account: 1, user: "s", line: []byte(`{"uid":"u2","giftId":7934,"gift":"Lion","diamonds":29999,"count":1,"streak":false,"done":true,"msg":"7400"}`)}
	fw.take(m)
	fw.take(m) // same message again: same id, so the queue's dedup drops it
	s := got()
	if len(s) != 2 || s[0].trx != "tt_7400" || s[1].trx != "tt_7400" || s[0].n != 1 {
		t.Fatalf("got %+v", s)
	}
}
