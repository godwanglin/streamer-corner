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
	st := ""
	st = logLiveState(2, "someone", st, "connecting", "")
	st = logLiveState(2, "someone", st, "offline", "")
	st = logLiveState(2, "someone", st, "connecting", "")
	st = logLiveState(2, "someone", st, "offline", "") // no change: not logged again
	st = logLiveState(2, "someone", st, "error", "room of someone failed, see @someone")
	_ = logLiveState(2, "someone", st, "live", "123")
	out := buf.String()
	if strings.Count(out, "live akun 2:") != 3 {
		t.Fatalf("want 3 lines, got:\n%s", out)
	}
	if strings.Contains(out, "someone") || strings.Contains(out, "@") {
		t.Fatalf("the TikTok name must not be logged:\n%s", out)
	}
}
