package httpapi

import "testing"

func TestLiveGiftCounting(t *testing.T) {
	h := &liveHub{feeds: map[int64]*liveFeed{1: {user: "x", wake: make(chan struct{})}}}
	lines := []string{
		// combo Rose: 1, 3, 5, final 5 never/also sent twice
		`{"account":1,"type":"gift","uid":"u1","giftId":5655,"group":"g1","streak":true,"done":false,"count":1,"diamonds":1}`,
		`{"account":1,"type":"gift","uid":"u1","giftId":5655,"group":"g1","streak":true,"done":false,"count":3,"diamonds":1}`,
		`{"account":1,"type":"gift","uid":"u1","giftId":5655,"group":"g1","streak":true,"done":false,"count":5,"diamonds":1}`,
		`{"account":1,"type":"gift","uid":"u1","giftId":5655,"group":"g1","streak":true,"done":true,"count":5,"diamonds":1}`,
		`{"account":1,"type":"gift","uid":"u1","giftId":5655,"group":"g1","streak":true,"done":true,"count":5,"diamonds":1}`,
		// a combo whose end never arrives still counts
		`{"account":1,"type":"gift","uid":"u2","giftId":5655,"group":"g2","streak":true,"done":false,"count":4,"diamonds":1}`,
		// a big gift, sent once
		`{"account":1,"type":"gift","uid":"u3","giftId":7934,"streak":false,"done":true,"count":1,"diamonds":500}`,
	}
	for _, l := range lines {
		h.handle([]byte(l))
	}
	f := h.feeds[1]
	if f.gifts != 10 || f.diamonds != 509 {
		t.Fatalf("gifts=%d diamonds=%d, want 10 and 509", f.gifts, f.diamonds)
	}
	// one row per streak: g1, g2 and the big gift
	if len(f.events) != 3 {
		t.Fatalf("events=%d, want 3", len(f.events))
	}
}
