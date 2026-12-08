package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"testing"
)

func signSaweria(body []byte, key string) string {
	var raw map[string]json.RawMessage
	json.Unmarshal(body, &raw)
	text := func(k string) string {
		var s string
		json.Unmarshal(raw[k], &s)
		return s
	}
	var amount int64
	json.Unmarshal(raw["amount_raw"], &amount)
	signed := text("version") + text("id") + strings.TrimSpace(strings.Trim(string(raw["amount_raw"]), "\n "))
	_ = amount
	signed = text("version") + text("id") + jsonNumber(raw["amount_raw"]) + text("donator_name") + text("donator_email")
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(signed))
	return hex.EncodeToString(mac.Sum(nil))
}

func jsonNumber(raw json.RawMessage) string {
	return strings.TrimSpace(string(raw))
}

func TestSaweriaSignature(t *testing.T) {
	body := []byte(`{"version":"1","created_at":"2026-12-08T02:00:00Z","id":"abc-123","amount_raw":50000,"cut":1500,"donator_name":"Budi","donator_email":"budi@mail.com","donator_is_user":false,"message":"semangat streaming"}`)
	raw := map[string]json.RawMessage{}
	if err := json.Unmarshal(body, &raw); err != nil {
		t.Fatal(err)
	}
	key := "streamkey-rahasia"
	if !saweriaSignature(raw, key, signSaweria(body, key)) {
		t.Fatal("valid signature rejected")
	}
	if saweriaSignature(raw, key, signSaweria(body, "kunci-lain")) {
		t.Fatal("wrong key accepted")
	}
	if saweriaSignature(raw, key, "") {
		t.Fatal("empty signature accepted")
	}
	d, _, err := saweriaRaw(body)
	if err != nil || d.AmountRaw != 50000 || d.DonatorName != "Budi" || d.Message != "semangat streaming" || d.Cut != 1500 {
		t.Fatalf("decoded %+v (%v)", d, err)
	}
}

// The callbacks Saweria actually sends carry neither version nor id, so the signature is
// computed over the amount and the two names alone and the donation still has to be accepted.
func TestSaweriaSignatureWithoutID(t *testing.T) {
	body := []byte(`{"amount_raw": 10000, "cut": 500, "donator_name": "Seseorang", "donator_email": "email@gmail.com", "donator_is_user": false, "message": "testing"}`)
	raw := map[string]json.RawMessage{}
	if err := json.Unmarshal(body, &raw); err != nil {
		t.Fatal(err)
	}
	key := "streamkey-rahasia"
	if !saweriaSignature(raw, key, signSaweria(body, key)) {
		t.Fatal("signature over the fields that are present was rejected")
	}
	d, got, err := saweriaRaw(body)
	if err != nil || got["amount_raw"] == nil || d.AmountRaw != 10000 || d.ID != "" || d.DonatorName != "Seseorang" {
		t.Fatalf("decoded %+v (%v)", d, err)
	}
	if saweriaEventID("") == "" || saweriaEventID("abc") != "abc" {
		t.Fatal("event id")
	}
}

// Saweria puts the scraped file under a field whose name depends on the platform, so any
// value on a trusted video CDN is picked up, and anything else is ignored.
func TestSaweriaMediaFile(t *testing.T) {
	cases := []struct {
		name, body, wantType, wantURL string
	}{
		{"youtube", `{"amount_raw":1000,"etc":{"type":"yt","id":"GJb1mBk8NXk","start":0,"end":10}}`, "youtube", "https://www.youtube.com/watch?v=GJb1mBk8NXk"},
		{"tiktok", `{"amount_raw":1000,"etc":{"type":"tiktok","id":"7700181551266434324","tiktok_url":"https://v19.tiktokcdn-us.com/a/b/video.mp4?mime_type=video_mp4"}}`, "video", "https://v19.tiktokcdn-us.com/a/b/video.mp4?mime_type=video_mp4"},
		{"reel any field", `{"amount_raw":1000,"etc":{"type":"instagram","reel_url":"https://scontent.cdninstagram.com/v/x.mp4"}}`, "video", "https://scontent.cdninstagram.com/v/x.mp4"},
		{"foreign host", `{"amount_raw":1000,"etc":{"type":"tiktok","tiktok_url":"https://evil.example.com/x.mp4"}}`, "", ""},
		{"no media", `{"amount_raw":1000,"etc":{"amount_to_display":1000}}`, "", ""},
	}
	for _, c := range cases {
		d, _, err := saweriaRaw([]byte(c.body))
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		gotType, gotURL := saweriaMedia(d)
		if gotType != c.wantType || gotURL != c.wantURL {
			t.Errorf("%s: got (%q, %q), want (%q, %q)", c.name, gotType, gotURL, c.wantType, c.wantURL)
		}
	}
}
