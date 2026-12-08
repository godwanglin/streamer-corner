package httpapi

import (
	"net/url"
	"regexp"
	"strings"
)

// reSaweriaKey is the shape of a Saweria stream key. Anything else (a pasted page that is not
// the overlay URL, stray text) is refused instead of being saved as a key that never matches.
var reSaweriaKey = regexp.MustCompile(`^[A-Za-z0-9_-]{8,200}$`)

// storedChannel is the channel that was just saved, or the one already stored when the field was
// left blank, so the reply never reports a channel as missing just because it was not retyped.
func storedChannel(a *API, accountID int64, saved string) string {
	if saved != "" {
		return saved
	}
	channels, err := a.store.SociabuzzChannels()
	if err != nil {
		return ""
	}
	return channels[accountID]
}

// parseSaweriaKey accepts the stream key itself or the overlay URL the Saweria dashboard
// shows, such as https://saweria.co/widgets/mediashare?streamKey=abc123.
// It returns "" when the input is a URL without a streamKey.
func parseSaweriaKey(raw string) string {
	raw = strings.TrimSpace(raw)
	if u, err := url.Parse(raw); err == nil && u.Scheme != "" && u.Host != "" {
		return strings.TrimSpace(u.Query().Get("streamKey"))
	}
	return raw
}

// isSociabuzzDashboard reports whether raw is the address of the overlay settings page in the
// Sociabuzz dashboard, such as /proaccount/tribe/overlay/alert1/1417349. The number in it is
// the account id, not the channel id, so it must not be read as one.
func isSociabuzzDashboard(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return false
	}
	first, _, _ := strings.Cut(strings.Trim(u.Path, "/"), "/")
	return first == "proaccount"
}

// parseSociabuzzChannel accepts the channel id or any Sociabuzz overlay widget URL. The id is
// the last all-digit part of the path, such as .../alert1/v3/5223662971?colorName=...
// It returns "" when the input is a URL without one, or the dashboard page address.
func parseSociabuzzChannel(raw string) string {
	raw = strings.TrimSpace(raw)
	if isSociabuzzDashboard(raw) {
		return ""
	}
	if u, err := url.Parse(raw); err == nil && u.Scheme != "" && u.Host != "" {
		parts := strings.Split(strings.Trim(u.Path, "/"), "/")
		for i := len(parts) - 1; i >= 0; i-- {
			if reChannel.MatchString(parts[i]) {
				return parts[i]
			}
		}
		return ""
	}
	return raw
}
