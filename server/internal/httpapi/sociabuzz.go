package httpapi

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strings"
	"time"
)

// sociabuzzWebhook receives donation callbacks. Sociabuzz publishes no payload format, so the
// raw body is logged (once we have seen a few, the field names below can be fixed) and the
// donation is read from whichever of the usual field names the body carries.
//
// The token in the URL is the streamer's own secret, so a callback can only ever land on the
// account it was addressed to.
func (a *API) sociabuzzWebhook(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<16))
	if err != nil {
		http.Error(w, "body tidak terbaca", http.StatusBadRequest)
		return
	}
	token := r.PathValue("token")
	if !reToken.MatchString(token) {
		http.NotFound(w, r)
		return
	}
	accountID, err := a.store.AccountBySociabuzzToken(token)
	if err != nil {
		log.Printf("sociabuzz: %v", err)
		http.Error(w, "gagal", http.StatusInternalServerError)
		return
	}
	if accountID == 0 {
		a.webhookLogger().record("sociabuzz", http.StatusNotFound, body)
		http.NotFound(w, r)
		return
	}
	// logged once the token is known to be real, so random posts never reach the file in full
	a.webhookLogger().record("sociabuzz", http.StatusOK, body)
	// Temporary, while the real field names are unknown. Headers included because the
	// signature, if any, arrives there. Remove once the format is confirmed.
	if r.Header.Get("Sb-Webhook-Token") == "" {
		http.Error(w, "token webhook tidak ada", http.StatusUnauthorized)
		return
	}
	var d sociabuzzDonation
	if err := json.Unmarshal(body, &d); err != nil || d.ID == "" {
		http.Error(w, "isi tidak valid", http.StatusBadRequest)
		return
	}
	if d.Amount <= 0 || d.Amount > 1_000_000_000 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	name := strings.TrimSpace(d.Supporter)
	if name == "" {
		name = "Seseorang"
	}
	a.publishDonation(accountID, 0, map[string]any{
		"id": "sociabuzz-" + d.ID, "source": "sociabuzz", "name": name,
		"amount": d.Amount, "message": strings.TrimSpace(d.Message), "at": time.Now().UnixMilli(),
		"mediaType": strings.ToLower(strings.TrimSpace(d.MediaType)), "mediaUrl": strings.TrimSpace(d.MediaURL),
	}, false)
	w.WriteHeader(http.StatusNoContent)
}

// sociabuzzDonation is what Sociabuzz posts. Confirmed from a real test notification
// (2026-12-08): id, amount, supporter, message, plus item, level, vote and content.
type sociabuzzDonation struct {
	ID        string `json:"id"`
	Amount    int64  `json:"amount"`
	Supporter string `json:"supporter"`
	Message   string `json:"message"`
	MediaType string `json:"media_type"`
	MediaURL  string `json:"media_url"`
}
