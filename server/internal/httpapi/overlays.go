package httpapi

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"bloxvacuum-streamerpanel/internal/overlay"
	"bloxvacuum-streamerpanel/internal/store"
)

const (
	maxOverlays     = 20
	maxOverlayItems = 40
	maxItemProps    = 2048 // bytes of JSON per item's props
	maxAssetBytes   = 5 << 20
	maxAssetsBytes  = 50 << 20
	maxAssetsCount  = 100
	overlayHold     = 25 * time.Second // a poll waits this long for an event
)

var (
	reItemID  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,24}$`)
	reAssetID = regexp.MustCompile(`^[a-f0-9]{32}$`)
	reToken   = regexp.MustCompile(`^[a-f0-9]{32}$`)

	// widget types the overlay page knows how to draw
	itemTypes = map[string]bool{"alert": true, "feed": true, "image": true, "text": true, "win": true, "jail": true, "donate": true, "comments": true, "gifts": true, "music": true}

	// browser-safe raster images only (no SVG: it can carry script)
	assetTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true}
)

// canvas is the overlay's size in CSS pixels; the page scales it to the browser source.
func canvas(aspect string) (w, h int, ok bool) {
	switch aspect {
	case "16:9":
		return 1920, 1080, true
	case "9:16":
		return 1080, 1920, true
	}
	return 0, 0, false
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err) // crypto/rand never fails on supported platforms
	}
	return hex.EncodeToString(b)
}

// overlayItem is one widget on the canvas. Array order is paint order (last = on top).
type overlayItem struct {
	ID     string          `json:"id"`
	Type   string          `json:"type"`
	Name   string          `json:"name"`
	X      int             `json:"x"`
	Y      int             `json:"y"`
	W      int             `json:"w"`
	H      int             `json:"h"`
	Hidden bool            `json:"hidden"`
	Locked bool            `json:"locked"` // editor only: can't be dragged, resized or nudged
	Props  json.RawMessage `json:"props"`
}

// cleanItems checks a layout from the editor and clamps every box into the canvas.
func (a *API) cleanItems(accountID int64, aspect string, raw json.RawMessage) (json.RawMessage, error) {
	cw, ch, _ := canvas(aspect)
	var items []overlayItem
	if len(raw) == 0 || string(raw) == "null" {
		raw = json.RawMessage("[]")
	}
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, errors.New("susunan overlay tidak valid")
	}
	if len(items) > maxOverlayItems {
		return nil, fmt.Errorf("maksimal %d item per overlay", maxOverlayItems)
	}
	seen := map[string]bool{}
	for i := range items {
		it := &items[i]
		if !reItemID.MatchString(it.ID) || seen[it.ID] || !itemTypes[it.Type] {
			return nil, errors.New("item overlay tidak valid")
		}
		seen[it.ID] = true
		it.Name = strings.TrimSpace(it.Name)
		if utf8.RuneCountInString(it.Name) > 40 {
			it.Name = string([]rune(it.Name)[:40])
		}
		it.W = clamp(it.W, 20, cw)
		it.H = clamp(it.H, 20, ch)
		it.X = clamp(it.X, -it.W+20, cw-20) // may hang off an edge, never vanish
		it.Y = clamp(it.Y, -it.H+20, ch-20)
		if len(it.Props) == 0 || string(it.Props) == "null" {
			it.Props = json.RawMessage("{}")
		}
		if len(it.Props) > maxItemProps {
			return nil, errors.New("pengaturan item terlalu besar: " + it.Name)
		}
		var props map[string]any
		if err := json.Unmarshal(it.Props, &props); err != nil {
			return nil, errors.New("pengaturan item tidak valid: " + it.Name)
		}
		if it.Type == "image" {
			if id, _ := props["assetId"].(string); id != "" {
				asset, err := a.store.Asset(id)
				if err != nil || asset.AccountID != accountID {
					return nil, errors.New("gambar untuk " + it.Name + " tidak ditemukan")
				}
			}
		}
		compact := &bytes.Buffer{}
		if err := json.Compact(compact, it.Props); err != nil {
			return nil, errors.New("pengaturan item tidak valid: " + it.Name)
		}
		it.Props = compact.Bytes()
	}
	return json.Marshal(items)
}

func clamp(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func overlayID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusNotFound, "overlay tidak ditemukan")
		return 0, false
	}
	return id, true
}

func (a *API) storeErr(w http.ResponseWriter, err error, what string) {
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, what+" tidak ditemukan")
		return
	}
	log.Printf("%s: %v", what, err)
	writeErr(w, http.StatusInternalServerError, "gagal")
}

// ---------------------------------------------------------------- streamer: overlays

func (a *API) listOverlays(w http.ResponseWriter, r *http.Request, acc store.Account) {
	list, err := a.store.Overlays(acc.ID)
	if err != nil {
		a.storeErr(w, err, "overlay")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": list})
}

func (a *API) createOverlay(w http.ResponseWriter, r *http.Request, acc store.Account) {
	var in struct {
		Name   string          `json:"name"`
		Aspect string          `json:"aspect"`
		Items  json.RawMessage `json:"items"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || utf8.RuneCountInString(name) > 40 {
		writeErr(w, http.StatusBadRequest, "nama overlay 1–40 karakter")
		return
	}
	if _, _, ok := canvas(in.Aspect); !ok {
		writeErr(w, http.StatusBadRequest, "pilih 16:9 atau 9:16")
		return
	}
	if n, err := a.store.CountOverlays(acc.ID); err != nil || n >= maxOverlays {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("maksimal %d overlay", maxOverlays))
		return
	}
	items, err := a.cleanItems(acc.ID, in.Aspect, in.Items)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	o, err := a.store.CreateOverlay(store.Overlay{AccountID: acc.ID, Name: name, Aspect: in.Aspect, Token: randomHex(16), Items: items})
	if err != nil {
		a.storeErr(w, err, "overlay")
		return
	}
	writeJSON(w, http.StatusOK, o)
}

func (a *API) getOverlay(w http.ResponseWriter, r *http.Request, acc store.Account) {
	id, ok := overlayID(w, r)
	if !ok {
		return
	}
	o, err := a.store.Overlay(acc.ID, id)
	if err != nil {
		a.storeErr(w, err, "overlay")
		return
	}
	writeJSON(w, http.StatusOK, o)
}

func (a *API) saveOverlay(w http.ResponseWriter, r *http.Request, acc store.Account) {
	id, ok := overlayID(w, r)
	if !ok {
		return
	}
	var in struct {
		Name   string          `json:"name"`
		Aspect string          `json:"aspect"`
		Items  json.RawMessage `json:"items"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || utf8.RuneCountInString(name) > 40 {
		writeErr(w, http.StatusBadRequest, "nama overlay 1–40 karakter")
		return
	}
	if _, _, ok := canvas(in.Aspect); !ok {
		writeErr(w, http.StatusBadRequest, "pilih 16:9 atau 9:16")
		return
	}
	items, err := a.cleanItems(acc.ID, in.Aspect, in.Items)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := a.store.UpdateOverlay(store.Overlay{ID: id, AccountID: acc.ID, Name: name, Aspect: in.Aspect, Items: items}); err != nil {
		a.storeErr(w, err, "overlay")
		return
	}
	o, err := a.store.Overlay(acc.ID, id)
	if err != nil {
		a.storeErr(w, err, "overlay")
		return
	}
	// open overlay pages redraw with the new layout straight away
	a.hub.Publish(acc.ID, overlay.Event{Type: "layout", Overlay: id})
	writeJSON(w, http.StatusOK, o)
}

func (a *API) deleteOverlay(w http.ResponseWriter, r *http.Request, acc store.Account) {
	id, ok := overlayID(w, r)
	if !ok {
		return
	}
	if err := a.store.DeleteOverlay(acc.ID, id); err != nil {
		a.storeErr(w, err, "overlay")
		return
	}
	a.hub.Publish(acc.ID, overlay.Event{Type: "revoked", Overlay: id})
	w.WriteHeader(http.StatusNoContent)
}

// rotateOverlayToken gives the overlay a new URL; pages on the old one stop.
func (a *API) rotateOverlayToken(w http.ResponseWriter, r *http.Request, acc store.Account) {
	id, ok := overlayID(w, r)
	if !ok {
		return
	}
	token := randomHex(16)
	if err := a.store.SetOverlayToken(acc.ID, id, token); err != nil {
		a.storeErr(w, err, "overlay")
		return
	}
	a.hub.Publish(acc.ID, overlay.Event{Type: "revoked", Overlay: id})
	writeJSON(w, http.StatusOK, map[string]any{"token": token})
}

// testOverlay shows a sample gift on one overlay only; the game is not involved, so it
// works without being in a server.
func (a *API) testOverlay(w http.ResponseWriter, r *http.Request, acc store.Account) {
	id, ok := overlayID(w, r)
	if !ok {
		return
	}
	if !a.testLimit.Allow("ov:" + acc.Username) {
		writeErr(w, http.StatusTooManyRequests, "terlalu cepat, tunggu sebentar")
		return
	}
	var in struct {
		GiftID int64  `json:"giftId"`
		Gift   string `json:"gift"`
		Coins  int    `json:"coins"`
		Amount int    `json:"amount"`
		Sender string `json:"sender"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if _, err := a.store.Overlay(acc.ID, id); err != nil {
		a.storeErr(w, err, "overlay")
		return
	}
	if in.Gift == "" || len(in.Gift) > 60 {
		writeErr(w, http.StatusBadRequest, "gift wajib")
		return
	}
	in.Amount = clamp(in.Amount, 1, 999)
	in.Sender = cutRunes(in.Sender, 30)
	rule, _, err := a.store.RuleFor(acc.ID, in.GiftID, in.Gift)
	if err != nil {
		log.Printf("rule lookup: %v", err)
	}
	ev := giftEvent(defaultGameID, "test-"+randomHex(6), in.GiftID, in.Gift, in.Sender, in.Coins, in.Amount, rule)
	ev.Overlay = id
	a.hub.Publish(acc.ID, ev)
	w.WriteHeader(http.StatusNoContent)
}

// giftEvent is what an overlay shows for one gift: what was sent and what it did in game.
func giftEvent(gameID, trxID string, giftID int64, gift, sender string, coins, amount int, rule store.Interaction) overlay.Event {
	data := map[string]any{
		"id": trxID, "giftId": giftID, "gift": gift, "sender": sender,
		"coins": coins, "amount": amount, "at": time.Now().UnixMilli(),
	}
	g, _ := findGame(gameID)
	if act, ok := g.action(rule.Action); ok {
		data["action"] = act.ID
		data["actionLabel"] = act.Label
		if act.Param != nil {
			v := rule.Value
			if v == 0 {
				v = act.Param.Default
			}
			data["value"] = v
			data["unit"] = act.Param.Unit
		}
	}
	return overlay.Event{Type: "gift", Data: data}
}

// ---------------------------------------------------------------- streamer: images

func (a *API) assetDir() string { return filepath.Join(a.cfg.DataDir, "overlay-assets") }

func (a *API) listAssets(w http.ResponseWriter, r *http.Request, acc store.Account) {
	list, err := a.store.Assets(acc.ID)
	if err != nil {
		a.storeErr(w, err, "gambar")
		return
	}
	count, used, _ := a.store.AssetUsage(acc.ID)
	writeJSON(w, http.StatusOK, map[string]any{
		"items": list, "count": count, "used": used,
		"maxCount": maxAssetsCount, "maxBytes": maxAssetsBytes, "maxFile": maxAssetBytes,
	})
}

// sameOrigin refuses cross-site form posts. Multipart can't use the JSON-only rule the
// other endpoints rely on, and the Lax cookie already isn't sent cross-site; this is a
// second lock on the same door.
func sameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	return err == nil && strings.EqualFold(u.Host, r.Host)
}

func (a *API) uploadAsset(w http.ResponseWriter, r *http.Request, acc store.Account) {
	if !sameOrigin(r) {
		writeErr(w, http.StatusForbidden, "ditolak")
		return
	}
	// a 5 MB upload on a slow line can outlast the server's default read timeout
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(2 * time.Minute))
	_ = rc.SetWriteDeadline(time.Now().Add(2*time.Minute + 15*time.Second)) // the write timeout counts from the request start
	count, used, err := a.store.AssetUsage(acc.ID)
	if err != nil {
		a.storeErr(w, err, "gambar")
		return
	}
	if count >= maxAssetsCount {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("maksimal %d gambar, hapus yang tidak dipakai dulu", maxAssetsCount))
		return
	}
	mr, err := r.MultipartReader()
	if err != nil {
		writeErr(w, http.StatusBadRequest, "kirim sebagai file")
		return
	}
	var part interface {
		io.Reader
		FileName() string
		FormName() string
	}
	for {
		p, err := mr.NextPart()
		if err != nil {
			writeErr(w, http.StatusBadRequest, "file tidak ditemukan")
			return
		}
		if p.FormName() == "file" {
			part = p
			break
		}
	}
	data, err := io.ReadAll(io.LimitReader(part, maxAssetBytes+1))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "upload terputus")
		return
	}
	if len(data) > maxAssetBytes {
		writeErr(w, http.StatusBadRequest, "gambar maksimal 5 MB")
		return
	}
	if used+int64(len(data)) > maxAssetsBytes {
		writeErr(w, http.StatusBadRequest, "ruang gambar penuh (maks 50 MB), hapus yang tidak dipakai dulu")
		return
	}
	mime := http.DetectContentType(data) // by content, not by the file name
	if !assetTypes[mime] {
		writeErr(w, http.StatusBadRequest, "format harus PNG, JPG, GIF, atau WebP")
		return
	}
	name := strings.TrimSpace(filepath.Base(part.FileName()))
	if name == "" || name == "." {
		name = "gambar"
	}
	if utf8.RuneCountInString(name) > 60 {
		name = string([]rune(name)[:60])
	}
	if err := os.MkdirAll(a.assetDir(), 0o755); err != nil {
		a.storeErr(w, err, "gambar")
		return
	}
	asset := store.Asset{ID: randomHex(16), AccountID: acc.ID, Name: name, Mime: mime, Size: int64(len(data)), CreatedAt: time.Now()}
	path := filepath.Join(a.assetDir(), asset.ID)
	if err := os.WriteFile(path, data, 0o644); err != nil {
		a.storeErr(w, err, "gambar")
		return
	}
	if err := a.store.AddAsset(asset); err != nil {
		os.Remove(path)
		a.storeErr(w, err, "gambar")
		return
	}
	writeJSON(w, http.StatusOK, asset)
}

func (a *API) deleteAsset(w http.ResponseWriter, r *http.Request, acc store.Account) {
	id := r.PathValue("id")
	if !reAssetID.MatchString(id) {
		writeErr(w, http.StatusNotFound, "gambar tidak ditemukan")
		return
	}
	if err := a.store.DeleteAsset(acc.ID, id); err != nil {
		a.storeErr(w, err, "gambar")
		return
	}
	if err := os.Remove(filepath.Join(a.assetDir(), id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("hapus file gambar: %v", err)
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---------------------------------------------------------------- public: the overlay page

func (a *API) overlayByToken(w http.ResponseWriter, r *http.Request) (store.Overlay, bool) {
	token := r.PathValue("token")
	if !reToken.MatchString(token) {
		http.NotFound(w, r)
		return store.Overlay{}, false
	}
	o, err := a.store.OverlayByToken(token)
	if err != nil {
		if !errors.Is(err, store.ErrNotFound) {
			log.Printf("overlay: %v", err)
		}
		http.NotFound(w, r)
		return o, false
	}
	return o, true
}

func (a *API) publicOverlay(w http.ResponseWriter, r *http.Request) {
	o, ok := a.overlayByToken(w, r)
	if !ok {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	out := map[string]any{"id": o.ID, "name": o.Name, "aspect": o.Aspect, "items": o.Items}
	if styles, err := a.store.DonationStyles(o.AccountID); err == nil {
		out["donationStyles"] = styles
	}
	if state, ok := a.states.Load(o.AccountID); ok {
		out["state"] = state // the last numbers the game reported, so a page shows them at once
	}
	if a.music != nil && overlayHasType(o.Items, "music") {
		out["music"] = a.music.state(o.AccountID, false) // the song playing now, so a reloaded page carries on
	}
	if overlayHasType(o.Items, "gifts") {
		out["giftList"] = a.giftList(o.AccountID)
	}
	writeJSON(w, http.StatusOK, out)
}

// giftEntry is one row of the "Daftar gift" widget: a gift and what it does in game.
type giftEntry struct {
	GiftID      int64  `json:"giftId"`
	Gift        string `json:"gift"`
	Action      string `json:"action"`
	ActionLabel string `json:"actionLabel"`
	Value       int    `json:"value,omitempty"`
	Unit        string `json:"unit,omitempty"`
}

// giftList is the account's gift rules as the overlay shows them, with the game default
// filled in where the streamer left the amount at 0.
func (a *API) giftList(accountID int64) []giftEntry {
	rules, err := a.store.Interactions(accountID)
	if err != nil {
		log.Printf("gift list: %v", err)
		return []giftEntry{}
	}
	out := make([]giftEntry, 0, len(rules))
	for _, r := range rules {
		act, ok := findAction(r.Action)
		if !ok {
			continue
		}
		e := giftEntry{GiftID: r.GiftID, Gift: r.GiftName, Action: act.ID, ActionLabel: act.Label}
		if act.Param != nil {
			e.Value, e.Unit = r.Value, act.Param.Unit
			if e.Value == 0 {
				e.Value = act.Param.Default
			}
		}
		out = append(out, e)
	}
	return out
}

func (a *API) streamerGiftList(w http.ResponseWriter, r *http.Request, acc store.Account) {
	writeJSON(w, http.StatusOK, map[string]any{"items": a.giftList(acc.ID)})
}

// overlayHasType reports whether a layout holds a visible widget of the given type.
func overlayHasType(items json.RawMessage, typ string) bool {
	var list []struct {
		Type   string `json:"type"`
		Hidden bool   `json:"hidden"`
	}
	if json.Unmarshal(items, &list) != nil {
		return false
	}
	for _, it := range list {
		if it.Type == typ && !it.Hidden {
			return true
		}
	}
	return false
}

// overlayPoll hands one overlay page the events after ?after=N, waiting up to
// overlayHold for one. Without ?after it answers at once with the current cursor, so a
// page that just opened doesn't replay old gifts. A gone overlay (deleted, new link)
// answers 404 and the page stops.
func (a *API) overlayPoll(w http.ResponseWriter, r *http.Request) {
	o, ok := a.overlayByToken(w, r)
	if !ok {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	raw := r.URL.Query().Get("after")
	if raw == "" {
		writeJSON(w, http.StatusOK, map[string]any{"cursor": a.hub.Cursor(o.AccountID), "events": []any{}})
		return
	}
	after, err := strconv.ParseUint(raw, 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "after tidak valid")
		return
	}
	a.noteCommentOverlay(o)
	if r.URL.Query().Get("editor") != "1" { // the editor preview plays no music
		a.noteMusicOverlay(o)
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(overlayHold + 15*time.Second))
	events, cursor, ok := a.hub.Poll(o.AccountID, o.ID, after, overlayHold, r.Context().Done())
	if !ok {
		writeErr(w, http.StatusTooManyRequests, "terlalu banyak halaman overlay terbuka")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cursor": cursor, "events": events})
}

func (a *API) serveAsset(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !reAssetID.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	asset, err := a.store.Asset(id)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(filepath.Join(a.assetDir(), id))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	h := w.Header()
	h.Set("Content-Type", asset.Mime)
	h.Set("Cache-Control", "public, max-age=31536000, immutable") // ids are never reused
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'")
	http.ServeContent(w, r, "", asset.CreatedAt, f)
}
