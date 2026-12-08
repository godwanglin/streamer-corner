// Package auth holds the panel's password hashing, session tokens and login throttling.
package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
)

const bcryptCost = 12

// HashPassword returns a bcrypt hash. bcrypt only reads the first 72 bytes, so longer
// passwords are refused by the caller.
func HashPassword(password string) (string, error) {
	h, err := bcrypt.GenerateFromPassword([]byte(password), bcryptCost)
	return string(h), err
}

func CheckPassword(hash, password string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

// dummyHash makes a login for an unknown username cost the same as a real one,
// so response time does not reveal which usernames exist.
var dummyHash, _ = bcrypt.GenerateFromPassword([]byte("bloxvacuum-timing-guard"), bcryptCost)

func BurnTime(password string) {
	_ = bcrypt.CompareHashAndPassword(dummyHash, []byte(password))
}

// NewToken returns a random session token (sent to the browser) and its SHA-256 hash
// (the only form stored, so a leaked database holds no usable sessions).
func NewToken() (token, hash string, err error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", "", err
	}
	token = hex.EncodeToString(b)
	return token, HashToken(token), nil
}

func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// Limiter allows at most Max attempts per key inside Window. Entries are swept as they
// expire, so the map never grows past the keys active within one window.
type Limiter struct {
	Max    int
	Window time.Duration

	mu        sync.Mutex
	hits      map[string]*bucket
	lastSweep time.Time
}

type bucket struct {
	count int
	start time.Time
}

func NewLimiter(max int, window time.Duration) *Limiter {
	return &Limiter{Max: max, Window: window, hits: map[string]*bucket{}}
}

// Allow records one attempt for key and reports whether it is within the limit.
func (l *Limiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if now.Sub(l.lastSweep) > l.Window {
		for k, b := range l.hits {
			if now.Sub(b.start) > l.Window {
				delete(l.hits, k)
			}
		}
		l.lastSweep = now
	}
	b := l.hits[key]
	if b == nil || now.Sub(b.start) > l.Window {
		b = &bucket{start: now}
		l.hits[key] = b
	}
	b.count++
	return b.count <= l.Max
}

// Reset clears a key after a successful login.
func (l *Limiter) Reset(key string) {
	l.mu.Lock()
	delete(l.hits, key)
	l.mu.Unlock()
}

// Size is the number of tracked keys (for tests).
func (l *Limiter) Size() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.hits)
}
