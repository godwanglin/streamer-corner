package httpapi

import (
	"encoding/json"
	"testing"
	"time"
)

type firedTrigger struct {
	id     string
	sender string
	amount int
}

func testEngine(list []liveTrigger) (*triggerEngine, *[]firedTrigger) {
	var got []firedTrigger
	te := &triggerEngine{state: map[int64]*triggerState{}}
	te.fire = func(_ int64, _ string, t liveTrigger, sender string, amount int) {
		got = append(got, firedTrigger{t.ID, sender, amount})
	}
	st := newTriggerState()
	st.list, st.loadedAt, st.room = list, time.Now().Add(time.Hour), "room1" // never reloads in the test
	te.state[1] = st
	return te, &got
}

func feed(te *triggerEngine, room, kind string, data map[string]any) {
	line, _ := json.Marshal(data)
	te.take(triggerMsg{account: 1, user: "streamer", room: room, kind: kind, line: line})
}

func TestLiveTriggers(t *testing.T) {
	list := []liveTrigger{
		{ID: "f", Kind: "follow", On: true, Action: "Kotoran"},
		{ID: "s", Kind: "share", On: true, Action: "Helper"},
		{ID: "l", Kind: "like", On: true, Action: "Boost2", Every: 100},
		{ID: "k", Kind: "keyword", On: true, Action: "Flood", Word: "!banjir"},
		{ID: "v", Kind: "viewers", On: true, Action: "WinAdd", Every: 50},
		{ID: "off", Kind: "follow", On: false, Action: "Jail"},
	}
	te, got := testEngine(list)

	// follow: once per viewer per live, the disabled rule never runs
	feed(te, "room1", "follow", map[string]any{"uid": "a", "handle": "aa"})
	feed(te, "room1", "follow", map[string]any{"uid": "a", "handle": "aa"})
	feed(te, "room1", "follow", map[string]any{"uid": "b", "handle": "bb"})
	if len(*got) != 2 || (*got)[0].id != "f" || (*got)[0].sender != "aa" || (*got)[1].sender != "bb" {
		t.Fatalf("follow: %+v", *got)
	}

	// share: the same viewer again within the limit does not count
	*got = nil
	feed(te, "room1", "share", map[string]any{"uid": "a"})
	feed(te, "room1", "share", map[string]any{"uid": "a"})
	if len(*got) != 1 || (*got)[0].id != "s" {
		t.Fatalf("share: %+v", *got)
	}

	// taps add up across viewers; crossing 100 twice at once runs it with amount 2
	*got = nil
	feed(te, "room1", "like", map[string]any{"uid": "a", "count": 60})
	if len(*got) != 0 {
		t.Fatalf("like too early: %+v", *got)
	}
	feed(te, "room1", "like", map[string]any{"uid": "b", "count": 150})
	if len(*got) != 1 || (*got)[0].amount != 2 || (*got)[0].sender != "" {
		t.Fatalf("like: %+v", *got)
	}

	// keyword: anywhere in the comment, any case; the same viewer waits before the next
	*got = nil
	feed(te, "room1", "chat", map[string]any{"uid": "a", "text": "ayo !BANJIR sekarang"})
	feed(te, "room1", "chat", map[string]any{"uid": "a", "text": "!banjir"})
	feed(te, "room1", "chat", map[string]any{"uid": "c", "text": "halo"})
	if len(*got) != 1 || (*got)[0].id != "k" {
		t.Fatalf("keyword: %+v", *got)
	}

	// viewers: once when the count is reached
	*got = nil
	feed(te, "room1", "viewers", map[string]any{"viewers": 40})
	feed(te, "room1", "viewers", map[string]any{"viewers": 55})
	feed(te, "room1", "viewers", map[string]any{"viewers": 70})
	if len(*got) != 1 || (*got)[0].id != "v" {
		t.Fatalf("viewers: %+v", *got)
	}

	// a new live starts the "once" limits over
	*got = nil
	feed(te, "room2", "follow", map[string]any{"uid": "a"})
	if len(*got) != 1 {
		t.Fatalf("new live: %+v", *got)
	}
}

func TestLiveTriggerCooldown(t *testing.T) {
	te, got := testEngine([]liveTrigger{{ID: "j", Kind: "join", On: true, Action: "Kotoran", Cooldown: 60}})
	feed(te, "room1", "join", map[string]any{"uid": "a"})
	feed(te, "room1", "join", map[string]any{"uid": "b"}) // another viewer, but the rule cools down
	if len(*got) != 1 {
		t.Fatalf("cooldown: %+v", *got)
	}
}

func TestCleanLiveTriggers(t *testing.T) {
	out, err := cleanLiveTriggers([]liveTrigger{
		{ID: "x", Kind: "like", Action: "Kotoran", Every: 3, Cooldown: 99999},
		{ID: "x", Kind: "keyword", Action: "Helper", Word: "  !Banjir "},
	})
	if err != nil {
		t.Fatal(err)
	}
	if out[0].Every != 10 || out[0].Cooldown != 3600 || out[1].Word != "!banjir" || out[1].ID == "x" {
		t.Fatalf("clean: %+v", out)
	}
	if _, err := cleanLiveTriggers([]liveTrigger{{Kind: "keyword", Action: "Helper"}}); err == nil {
		t.Error("an empty keyword must be refused")
	}
	if _, err := cleanLiveTriggers([]liveTrigger{{Kind: "hack", Action: "Helper"}}); err == nil {
		t.Error("an unknown kind must be refused")
	}
	if _, err := cleanLiveTriggers([]liveTrigger{{Kind: "follow", Action: "Nope"}}); err == nil {
		t.Error("an unknown action must be refused")
	}
}
