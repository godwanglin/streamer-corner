package httpapi

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Saweria posts one of these for every donation. The signature covers version, id,
// amount_raw, donator_name and donator_email joined with nothing between them, so the
// raw text of those fields is what has to be checked, not the decoded values.
type saweriaDonation struct {
	Version       string
	ID            string
	CreatedAt     string
	AmountRaw     int64
	Cut           int64
	DonatorName   string
	DonatorEmail  string
	DonatorIsUser bool
	Message       string
	// Media is filled from the "etc" object when the donor attached a video.
	MediaType  string
	MediaID    string
	MediaStart int
	MediaEnd   int
	MediaFile  string // direct mp4 address Saweria scraped for a TikTok share
}

// saweriaRaw decodes a callback and keeps the exact text of the signed fields.
func saweriaRaw(body []byte) (saweriaDonation, map[string]json.RawMessage, error) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(body, &raw); err != nil {
		return saweriaDonation{}, nil, err
	}
	text := func(k string) string {
		var s string
		if json.Unmarshal(raw[k], &s) != nil {
			return ""
		}
		return s
	}
	num := func(k string) int64 {
		var n int64
		if json.Unmarshal(raw[k], &n) != nil {
			return 0
		}
		return n
	}
	d := saweriaDonation{
		Version: text("version"), ID: text("id"), CreatedAt: text("created_at"),
		AmountRaw: num("amount_raw"), Cut: num("cut"),
		DonatorName: text("donator_name"), DonatorEmail: text("donator_email"),
		Message: text("message"),
	}
	json.Unmarshal(raw["donator_is_user"], &d.DonatorIsUser)
	var etc map[string]any
	json.Unmarshal(raw["etc"], &etc)
	if s, _ := etc["type"].(string); s != "" {
		d.MediaType = s
	}
	if s, _ := etc["id"].(string); s != "" {
		d.MediaID = s
	}
	if n, ok := etc["start"].(float64); ok {
		d.MediaStart = int(n)
	}
	if n, ok := etc["end"].(float64); ok {
		d.MediaEnd = int(n)
	}
	// The file address has no fixed field name (tiktok_url for TikTok, something else for a
	// Reel), so any https value on a video CDN counts.
	for _, v := range etc {
		if s, ok := v.(string); ok && d.MediaFile == "" && videoFileHost(s) {
			d.MediaFile = s
		}
	}
	return d, raw, nil
}

// videoFileHost reports whether s is a direct video file on a CDN we trust. Saweria scrapes the
// share itself and only the resulting file is ever played.
func videoFileHost(s string) bool {
	u, err := url.Parse(s)
	if err != nil || u.Scheme != "https" {
		return false
	}
	h := u.Hostname()
	return strings.HasSuffix(h, ".tiktokcdn.com") || strings.HasSuffix(h, ".tiktokcdn-us.com") ||
		strings.HasSuffix(h, ".cdninstagram.com") || strings.HasSuffix(h, ".fbcdn.net")
}

// reYouTubeID is the shape of a YouTube video id; anything else is not built into a link.
var reYouTubeID = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)

// saweriaMedia turns the "etc" media fields into the type and link the overlay plays.
// Saweria sends only the video id, so the link is rebuilt from it. Unknown types are dropped.
func saweriaMedia(d saweriaDonation) (string, string) {
	switch strings.ToLower(d.MediaType) {
	case "yt", "youtube":
		if reYouTubeID.MatchString(d.MediaID) {
			return "youtube", "https://www.youtube.com/watch?v=" + d.MediaID
		}
	case "tiktok", "ig", "instagram", "reel", "reels":
		if videoFileHost(d.MediaFile) {
			return "video", d.MediaFile
		}
	}
	return "", ""
}

// saweriaEventID is the donation's own id, or a fresh one when Saweria sent none.
func saweriaEventID(id string) string {
	if id != "" {
		return id
	}
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(b)
}

// saweriaSignature reports whether the header matches the body signed with the stream key.
// Saweria's own check builds the signed text from the raw field values in this order.
func saweriaSignature(raw map[string]json.RawMessage, key, header string) bool {
	if key == "" || header == "" {
		return false
	}
	text := func(k string) string {
		var s string
		json.Unmarshal(raw[k], &s)
		return s
	}
	var amount int64
	json.Unmarshal(raw["amount_raw"], &amount)
	signed := text("version") + text("id") + strconv.FormatInt(amount, 10) + text("donator_name") + text("donator_email")
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(signed))
	return hmac.Equal([]byte(hex.EncodeToString(mac.Sum(nil))), []byte(strings.ToLower(strings.TrimSpace(header))))
}

// saweriaWebhook receives donation callbacks. Saweria signs each one but does not say which
// streamer it belongs to, so the signature is tried against every saved stream key.
func (a *API) saweriaWebhook(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<16))
	if err != nil {
		http.Error(w, "body tidak terbaca", http.StatusBadRequest)
		return
	}
	d, raw, err := saweriaRaw(body)
	// Saweria's live callbacks omit version and id even though the docs list them, so only the
	// amount is required here. Missing text fields sign as empty strings.
	if err != nil || raw["amount_raw"] == nil {
		a.webhookLogger().record("saweria", http.StatusBadRequest, body)
		http.Error(w, "isi tidak valid", http.StatusBadRequest)
		return
	}
	accounts, err := a.store.SaweriaAccounts()
	if err != nil {
		log.Printf("saweria: %v", err)
		http.Error(w, "gagal", http.StatusInternalServerError)
		return
	}
	sig := r.Header.Get("Saweria-Callback-Signature")
	accountID := int64(0)
	for id, key := range accounts {
		if saweriaSignature(raw, key, sig) {
			accountID = id
			break
		}
	}
	if accountID == 0 {
		// Only the header, never the body or the key: a mismatch means the signed field order is
		// wrong, and the header is what shows it.
		log.Printf("saweria: tanda tangan tidak cocok (header %q)", sig)
		a.webhookLogger().record("saweria", http.StatusUnauthorized, body)
		http.Error(w, "tanda tangan tidak cocok", http.StatusUnauthorized)
		return
	}
	if d.AmountRaw <= 0 || d.AmountRaw > 1_000_000_000 {
		a.webhookLogger().record("saweria", http.StatusNoContent, body)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	name := strings.TrimSpace(d.DonatorName)
	if name == "" {
		name = "Seseorang"
	}
	mediaType, mediaURL := saweriaMedia(d)
	seconds := 0
	if mediaURL != "" {
		seconds = d.MediaEnd - d.MediaStart
		if seconds < 1 {
			seconds = 1
		}
		if seconds > 300 {
			seconds = 300
		}
	}
	a.publishDonation(accountID, 0, map[string]any{
		"id": "saweria-" + saweriaEventID(d.ID), "source": "saweria", "name": name,
		"amount": d.AmountRaw, "message": strings.TrimSpace(d.Message), "at": time.Now().UnixMilli(),
		"mediaType": mediaType, "mediaUrl": mediaURL, "seconds": seconds, "start": d.MediaStart,
	}, false)
	a.webhookLogger().record("saweria", http.StatusNoContent, body)
	w.WriteHeader(http.StatusNoContent)
}
