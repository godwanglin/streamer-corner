package auth

import (
	"fmt"
	"testing"
	"time"
)

func TestLimiterBlocksAfterMax(t *testing.T) {
	l := NewLimiter(3, time.Minute)
	for i := 0; i < 3; i++ {
		if !l.Allow("ip") {
			t.Fatalf("attempt %d blocked too early", i+1)
		}
	}
	if l.Allow("ip") {
		t.Fatal("4th attempt should be blocked")
	}
	l.Reset("ip")
	if !l.Allow("ip") {
		t.Fatal("reset should allow again")
	}
}

// Keys from an old window are swept, so many different IPs do not grow the map forever.
func TestLimiterSweepsOldKeys(t *testing.T) {
	l := NewLimiter(5, 20*time.Millisecond)
	for i := 0; i < 1000; i++ {
		l.Allow(fmt.Sprintf("ip-%d", i))
	}
	time.Sleep(50 * time.Millisecond)
	l.Allow("fresh")
	if n := l.Size(); n != 1 {
		t.Fatalf("expected only the fresh key after sweep, got %d", n)
	}
}

func TestPasswordAndToken(t *testing.T) {
	h, err := HashPassword("rahasia-panjang")
	if err != nil {
		t.Fatal(err)
	}
	if !CheckPassword(h, "rahasia-panjang") || CheckPassword(h, "salah") {
		t.Fatal("password check wrong")
	}
	tok, hash, err := NewToken()
	if err != nil || len(tok) != 64 || HashToken(tok) != hash || tok == hash {
		t.Fatal("token/hash wrong")
	}
}
