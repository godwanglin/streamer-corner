package httpapi

import (
	"bytes"
	"log"
	"os"
	"strings"
	"testing"
)

func TestLogLiveState(t *testing.T) {
	var buf bytes.Buffer
	log.SetOutput(&buf)
	defer log.SetOutput(os.Stderr)
	var entries []*liveLogMsg
	st := ""
	step := func(state, detail string) {
		var e *liveLogMsg
		st, e = logLiveState(2, "someone", st, state, detail)
		if e != nil {
			entries = append(entries, e)
		}
	}
	step("connecting", "")
	step("offline", "")
	step("connecting", "")
	step("offline", "") // no change: not logged again
	step("error", "room of someone failed, see @someone")
	step("live", "7400000000000123456")
	step("live", "7400000000000123456") // same room: nothing
	step("info", "room berganti")       // a note always goes in, the state stays
	step("live", "7400000000000999999") // another broadcast: logged
	out := buf.String()
	if strings.Count(out, "live akun 2:") != 5 || len(entries) != 5 {
		t.Fatalf("want 5 lines, got %d:\n%s", len(entries), out)
	}
	if strings.Contains(out, "someone") || strings.Contains(out, "@") {
		t.Fatalf("the TikTok name must not be logged:\n%s", out)
	}
	if entries[2].Room != "123456" || entries[4].Room != "999999" || !strings.Contains(out, "room ...999999") {
		t.Fatalf("room tail wrong: %+v / %s", entries, out)
	}
	if strings.Contains(out, "7400000000000") {
		t.Fatalf("the full room id must not be logged:\n%s", out)
	}
}
