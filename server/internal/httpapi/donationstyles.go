package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"bloxvacuum-streamerpanel/internal/overlay"
	"bloxvacuum-streamerpanel/internal/store"
)

const (
	maxDonationStyles    = 20
	maxDonationStyleSize = 12 << 10 // bytes of JSON per style
	maxStyleDepth        = 6
)

// cleanDonationStyles checks the list the style editor sends. The page that draws a style
// clamps every number, colour and choice again, so this only guards what reaches the database:
// shape, size, ids, and that badge images belong to the account.
func (a *API) cleanDonationStyles(accountID int64, raw json.RawMessage) (json.RawMessage, error) {
	var items []map[string]any
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, errors.New("daftar gaya tidak valid")
	}
	if len(items) > maxDonationStyles {
		return nil, fmt.Errorf("maksimal %d gaya donasi", maxDonationStyles)
	}
	seen := map[string]bool{}
	for _, it := range items {
		id, _ := it["id"].(string)
		if !reItemID.MatchString(id) || seen[id] {
			return nil, errors.New("gaya donasi tidak valid")
		}
		seen[id] = true
		name, _ := it["name"].(string)
		name = strings.TrimSpace(name)
		if name == "" || utf8.RuneCountInString(name) > 40 {
			return nil, errors.New("nama gaya 1–40 karakter")
		}
		it["name"] = name
		if err := a.checkStyleValue(accountID, "", it, 0); err != nil {
			return nil, fmt.Errorf("gaya %q: %w", name, err)
		}
		b, err := json.Marshal(it)
		if err != nil || len(b) > maxDonationStyleSize {
			return nil, fmt.Errorf("gaya %q terlalu besar", name)
		}
	}
	return json.Marshal(items)
}

func (a *API) checkStyleValue(accountID int64, key string, v any, depth int) error {
	switch t := v.(type) {
	case map[string]any:
		if depth >= maxStyleDepth {
			return errors.New("susunan terlalu dalam")
		}
		for k, child := range t {
			if len(k) > 32 {
				return errors.New("nama pengaturan terlalu panjang")
			}
			if err := a.checkStyleValue(accountID, k, child, depth+1); err != nil {
				return err
			}
		}
	case []any:
		return errors.New("pengaturan tidak valid")
	case string:
		if utf8.RuneCountInString(t) > 120 {
			return errors.New("teks terlalu panjang (maks 120 karakter)")
		}
		if key == "assetId" && t != "" {
			if !reAssetID.MatchString(t) {
				return errors.New("gambar tidak valid")
			}
			asset, err := a.store.Asset(t)
			if err != nil || asset.AccountID != accountID {
				return errors.New("gambar lencana tidak ditemukan")
			}
		}
	}
	return nil
}

func (a *API) donationStyles(w http.ResponseWriter, r *http.Request, acc store.Account) {
	items, err := a.store.DonationStyles(acc.ID)
	if err != nil {
		a.storeErr(w, err, "gaya donasi")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) saveDonationStyles(w http.ResponseWriter, r *http.Request, acc store.Account) {
	r.Body = http.MaxBytesReader(w, r.Body, maxDonationStyles*maxDonationStyleSize+4096)
	var in struct {
		Items json.RawMessage `json:"items"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	items, err := a.cleanDonationStyles(acc.ID, in.Items)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := a.store.SetDonationStyles(acc.ID, items); err != nil {
		a.storeErr(w, err, "gaya donasi")
		return
	}
	// every open overlay page reloads and picks the new look up straight away
	a.hub.Publish(acc.ID, overlay.Event{Type: "layout"})
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// testDonation shows a sample donation on one overlay (or all of them), optionally with a
// YouTube media share, so a style can be checked in the real browser source.
func (a *API) testDonation(w http.ResponseWriter, r *http.Request, acc store.Account) {
	if !a.testLimit.Allow("dn:" + acc.Username) {
		writeErr(w, http.StatusTooManyRequests, "terlalu cepat, tunggu sebentar")
		return
	}
	var in struct {
		Name    string `json:"name"`
		Amount  int64  `json:"amount"`
		Message string `json:"message"`
		Media   string `json:"media"`
		Overlay int64  `json:"overlay"` // 0 = every overlay of the account
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if in.Overlay != 0 {
		if _, err := a.store.Overlay(acc.ID, in.Overlay); err != nil {
			a.storeErr(w, err, "overlay")
			return
		}
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = "Seseorang"
	}
	if utf8.RuneCountInString(name) > 40 {
		name = string([]rune(name)[:40])
	}
	message := strings.TrimSpace(in.Message)
	if utf8.RuneCountInString(message) > 200 {
		message = string([]rune(message)[:200])
	}
	if in.Amount < 1 || in.Amount > 100_000_000 {
		in.Amount = 50000
	}
	data := map[string]any{
		"id": "test-" + randomHex(6), "source": "test", "name": name, "amount": in.Amount,
		"message": message, "at": time.Now().UnixMilli(),
	}
	if media := strings.TrimSpace(in.Media); media != "" {
		u, err := url.Parse(media)
		host := ""
		if err == nil {
			host = strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
		}
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || len(media) > 300 ||
			(host != "youtube.com" && host != "m.youtube.com" && host != "youtu.be") {
			writeErr(w, http.StatusBadRequest, "link contoh harus link YouTube")
			return
		}
		data["mediaType"] = "youtube"
		data["mediaUrl"] = media
		data["start"] = 0
	}
	writeJSON(w, http.StatusOK, map[string]any{"tts": a.publishDonation(acc.ID, in.Overlay, data, true)})
}
