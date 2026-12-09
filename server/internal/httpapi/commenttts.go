package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"bloxvacuum-streamerpanel/internal/overlay"
	"bloxvacuum-streamerpanel/internal/store"
)

// Comments from the TikTok LIVE read aloud on the overlay's "Suara komentar" widget.
// Every comment is a candidate, at most one is read per Gap seconds and each viewer at most
// once per PerUser seconds. A comment that comes in during the gap waits for it (the newest
// few, briefly), so a quiet chat still gets read; a busy one never builds a backlog.
// The voice is either the browser's own speech (free, made on the overlay page) or the
// account's ElevenLabs voice from the donation TTS (capped per hour, then the free voice).

const (
	commentListenFor = 70 * time.Second       // an overlay with the widget counts as open this long after its last poll
	commentCacheFor  = 10 * time.Second       // settings are re-read at most this often per account
	commentWaitMax   = 3                      // comments held back for the end of the gap
	commentBatchWait = 500 * time.Millisecond // ElevenLabs: wait this long for more comments to read together
	commentBatchMax  = 5                      // ... or until this many came in
	commentStale     = 25 * time.Second       // a held comment older than this is no longer read
	elevenPauseFor   = 10 * time.Minute       // ElevenLabs refused the account (payment, key): use the free voice meanwhile
)

type commentTTSSettings struct {
	Enabled  bool   `json:"enabled"`
	Engine   string `json:"engine"`   // "browser" (free) or "elevenlabs"
	Template string `json:"template"` // {nama} {pesan}
	Gap      int    `json:"gap"`      // seconds between two read comments
	PerUser  int    `json:"perUser"`  // seconds before the same viewer is read again
	MaxChars int    `json:"maxChars"`
	MinChars int    `json:"minChars"` // shorter comments ("p", "wkwk") are skipped
	Volume   int    `json:"volume"`
	Speed    int    `json:"speed"`
	HourCap  int    `json:"hourCap"`  // ElevenLabs readings per hour before falling back to the free voice
	SkipCmd  bool   `json:"skipCmd"`  // skip comments starting with ! or /
	SkipHost bool   `json:"skipHost"` // skip the streamer's own comments
	PlayOn   string `json:"playOn"`   // always "panel": a panel tab reads them (overlays only show the text)
	Lang     string `json:"lang"`     // browser voice language, e.g. "id-ID"
	Voice    string `json:"voice"`    // browser voice name ("" = the best one for Lang)
	// ElevenLabs: the language it must read in ("su", "jv", ...); "" = guessed from each comment
	ElevenLang string `json:"elevenLang"`
	// ElevenLabs voice for comments; empty = the one picked for the donation TTS
	VoiceID       string `json:"voiceId"`
	VoiceName     string `json:"voiceName"`
	VoiceCover    string `json:"voiceCover"`
	VoiceOwner    string `json:"voiceOwner"`
	VoiceProvider string `json:"voiceProvider"`
}

// commentVoice: the donation TTS settings (word filter, model) with the comments' own voice, if
// one was picked.
func commentVoice(set commentTTSSettings, donation ttsSettings) ttsSettings {
	donation.Lang = set.ElevenLang
	if set.VoiceID == "" {
		return donation
	}
	donation.VoiceID, donation.VoiceName, donation.VoiceCover = set.VoiceID, set.VoiceName, set.VoiceCover
	donation.VoiceOwner, donation.VoiceProvider = set.VoiceOwner, set.VoiceProvider
	return donation
}

func defaultCommentTTS() commentTTSSettings {
	return commentTTSSettings{
		Engine: "browser", Template: "{nama} bilang {pesan}", Gap: 0, PerUser: 0, MaxChars: 100, MinChars: 3,
		Volume: 80, Speed: 100, HourCap: 150, SkipCmd: true, SkipHost: true,
		PlayOn: "panel", Lang: "id-ID",
	}
}

func (s *commentTTSSettings) clean() error {
	if s.Engine != "elevenlabs" {
		s.Engine = "browser"
	}
	s.Template = strings.TrimSpace(s.Template)
	if s.Template == "" || utf8.RuneCountInString(s.Template) > 80 {
		return errors.New("format bacaan 1–80 karakter")
	}
	if !strings.Contains(s.Template, "{pesan}") {
		return errors.New("format bacaan harus memuat {pesan}")
	}
	s.Gap = clamp(s.Gap, 0, 120) // 0: read one after another, the overlay queues them
	s.PerUser = clamp(s.PerUser, 0, 3600)
	s.MaxChars = clamp(s.MaxChars, 20, 200)
	s.MinChars = clamp(s.MinChars, 1, 20)
	s.Volume = clamp(s.Volume, 0, 100)
	s.Speed = clamp(s.Speed, 50, 150)
	s.HourCap = clamp(s.HourCap, 0, 1000)
	s.PlayOn = "panel" // the overlay (OBS / LIVE Studio) no longer speaks; it shows the text
	if !reLang.MatchString(s.Lang) {
		s.Lang = "id-ID"
	}
	s.Voice = shorten(strings.TrimSpace(s.Voice), 120)
	if !reSpeechLang.MatchString(s.ElevenLang) {
		s.ElevenLang = ""
	}
	s.VoiceID = strings.TrimSpace(s.VoiceID)
	if s.VoiceID != "" && !reVoiceID.MatchString(s.VoiceID) {
		return errors.New("suara tidak valid")
	}
	if s.VoiceID == "" {
		s.VoiceName, s.VoiceCover, s.VoiceOwner, s.VoiceProvider = "", "", "", ""
		return nil
	}
	s.VoiceName = shorten(strings.TrimSpace(s.VoiceName), 60)
	if !strings.HasPrefix(s.VoiceCover, "https://") || len(s.VoiceCover) > 400 {
		s.VoiceCover = ""
	}
	if !reVoiceOwner.MatchString(s.VoiceOwner) {
		s.VoiceOwner = ""
	}
	if s.VoiceProvider != "fish" && s.VoiceProvider != "elevenlabs" {
		s.VoiceProvider = ""
	}
	return nil
}

var commentSlots = make(chan struct{}, 2)

var (
	reLang       = regexp.MustCompile(`^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,4}){0,2}$`)
	reSpeechLang = regexp.MustCompile(`^[a-z]{2,3}$`) // ISO 639 code sent to ElevenLabs
)

func (a *API) loadCommentTTS(accountID int64) commentTTSSettings {
	set := defaultCommentTTS()
	raw, err := a.store.CommentTTSSettings(accountID)
	if err != nil {
		log.Printf("comment tts settings: %v", err)
		return set
	}
	if raw != nil {
		_ = json.Unmarshal(raw, &set)
	}
	set.PlayOn = "panel" // saved before the panel became the only place that reads them
	return set
}

// ---------------------------------------------------------------- text

// speakableName keeps letters, digits and spaces of a TikTok nickname, so emoji and decorations
// are not read out ("✨Rina✨" -> "Rina").
func speakableName(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			b.WriteRune(r)
		case r == ' ' || r == '_' || r == '.' || r == '-':
			b.WriteRune(' ')
		}
	}
	out := strings.TrimSpace(reSpaces.ReplaceAllString(b.String(), " "))
	if utf8.RuneCountInString(out) > 24 {
		out = string([]rune(out)[:24])
	}
	return out
}

// speakableComment drops emoji and symbols a speech engine would read by name, keeping words
// and ordinary punctuation.
func speakableComment(s string) string {
	s = cleanSpoken(s, false)
	var b strings.Builder
	for _, r := range s {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsSpace(r):
			b.WriteRune(r)
		case strings.ContainsRune(".,!?'\"-:;()%", r):
			b.WriteRune(r)
		default:
			b.WriteRune(' ')
		}
	}
	return strings.TrimSpace(reSpaces.ReplaceAllString(b.String(), " "))
}

func letterCount(s string) int {
	n := 0
	for _, r := range s {
		if unicode.IsLetter(r) {
			n++
		}
	}
	return n
}

// commentText is what gets read for one comment, "" when it should be skipped.
func commentText(set commentTTSSettings, filter ttsSettings, name, message string) string {
	msg := speakableComment(message)
	bad := badWordFilter(filter)
	if bad != nil {
		msg = strings.TrimSpace(reSpaces.ReplaceAllString(bad.ReplaceAllString(msg, " "), " "))
	}
	if letterCount(msg) < set.MinChars {
		return ""
	}
	n := speakableName(name)
	if n == "" {
		n = "Penonton"
	}
	text := strings.NewReplacer("{nama}", n, "{pesan}", msg).Replace(set.Template)
	if bad != nil {
		text = bad.ReplaceAllString(text, " ")
	}
	if set.Lang == "" || strings.HasPrefix(strings.ToLower(set.Lang), "id") {
		text = numbersToWords(text) // in Indonesian; other languages read digits themselves
	}
	text = strings.TrimSpace(reSpaces.ReplaceAllString(text, " "))
	if utf8.RuneCountInString(text) > set.MaxChars {
		runes := []rune(text)[:set.MaxChars]
		if i := strings.LastIndex(string(runes), " "); i > len(string(runes))/2 {
			text = string(runes)[:i]
		} else {
			text = string(runes)
		}
	}
	return strings.TrimSpace(text)
}

// ---------------------------------------------------------------- picking comments

type commentMsg struct {
	account int64
	user    string // streamer's TikTok
	line    []byte
}

type commentState struct {
	set      commentTTSSettings
	filter   ttsSettings
	loadedAt time.Time
	last     time.Time            // last comment read
	viewers  map[string]time.Time // viewer -> last read
	hour     time.Time            // start of the current ElevenLabs hour window
	inHour   int
	waiting  []heldComment // came in during the gap, newest last
	timer    *time.Timer   // reads the next waiting comment when the gap is over
	batch    []batchPiece  // ElevenLabs: comments read together as one voice request
	bTimer   *time.Timer   // sends the batch commentBatchWait after its first comment
}

type batchPiece struct{ name, shown, spoken string }

type heldComment struct {
	uid, name, text string
	at              time.Time
}

type commentReader struct {
	api       *API
	mu        sync.Mutex
	state     map[int64]*commentState
	listeners map[int64]time.Time // account -> last poll of an overlay with the widget
}

func (a *API) startCommentTTS() {
	cr := &commentReader{api: a, state: map[int64]*commentState{}, listeners: map[int64]time.Time{}}
	a.comments = cr
	go func() {
		for m := range a.live.comments {
			if a.music != nil {
				a.music.take(m) // "!play …" requests; never blocks
			}
			cr.take(m)
		}
	}()
}

// listening marks that an overlay with the widget is open for the account.
func (cr *commentReader) listening(accountID int64) {
	cr.mu.Lock()
	cr.listeners[accountID] = time.Now()
	cr.mu.Unlock()
}

func (cr *commentReader) hasListener(accountID int64) bool {
	cr.mu.Lock()
	defer cr.mu.Unlock()
	t, ok := cr.listeners[accountID]
	if ok && time.Since(t) > commentListenFor {
		delete(cr.listeners, accountID)
		return false
	}
	return ok
}

func (cr *commentReader) forget(accountID int64) {
	cr.mu.Lock()
	if st := cr.state[accountID]; st != nil {
		if st.timer != nil {
			st.timer.Stop()
		}
		if st.bTimer != nil {
			st.bTimer.Stop()
		}
	}
	delete(cr.state, accountID)
	cr.mu.Unlock()
}

func (cr *commentReader) take(m commentMsg) {
	if !cr.hasListener(m.account) {
		return // nobody would hear it
	}
	var c struct {
		UID    string `json:"uid"`
		Handle string `json:"handle"`
		Name   string `json:"name"`
		Text   string `json:"text"`
	}
	if json.Unmarshal(m.line, &c) != nil || strings.TrimSpace(c.Text) == "" {
		return
	}
	now := time.Now()
	cr.mu.Lock()
	st := cr.state[m.account]
	if st == nil || now.Sub(st.loadedAt) > commentCacheFor {
		// the database is read without the lock, so overlay polls never wait on it
		cr.mu.Unlock()
		set, filter := cr.api.loadCommentTTS(m.account), cr.api.loadTTS(m.account)
		cr.mu.Lock()
		st = cr.state[m.account]
		if st == nil {
			st = &commentState{viewers: map[string]time.Time{}}
			cr.state[m.account] = st
		}
		st.set, st.filter, st.loadedAt = set, filter, now
	}
	set := st.set
	text := strings.TrimSpace(c.Text)
	switch {
	case !set.Enabled:
	case set.SkipCmd && (strings.HasPrefix(text, "!") || strings.HasPrefix(text, "/")):
	case set.SkipHost && c.Handle != "" && strings.EqualFold(c.Handle, m.user):
	case cr.tooSoon(st, c.UID, now):
	case now.Sub(st.last) < time.Duration(set.Gap)*time.Second:
		// wait for the gap instead of dropping it: one per viewer, the newest few
		if commentText(set, st.filter, c.Name, text) == "" {
			break
		}
		held := heldComment{uid: c.UID, name: c.Name, text: text, at: now}
		replaced := false
		for i, h := range st.waiting {
			if c.UID != "" && h.uid == c.UID {
				st.waiting[i], replaced = held, true // keeps its place, says the newer thing
				break
			}
		}
		if !replaced {
			st.waiting = append(st.waiting, held)
		}
		if len(st.waiting) > commentWaitMax {
			st.waiting = st.waiting[len(st.waiting)-commentWaitMax:]
		}
		if st.timer == nil {
			account := m.account
			st.timer = time.AfterFunc(st.last.Add(time.Duration(set.Gap)*time.Second).Sub(now), func() { cr.readWaiting(account) })
		}
	default:
		if pub := cr.readLocked(m.account, st, c.UID, c.Name, text, now); pub != nil {
			cr.mu.Unlock()
			pub()
			return
		}
	}
	cr.mu.Unlock()
}

// tooSoon: this viewer was read less than PerUser seconds ago.
func (cr *commentReader) tooSoon(st *commentState, uid string, now time.Time) bool {
	return uid != "" && st.set.PerUser > 0 && now.Sub(st.viewers[uid]) < time.Duration(st.set.PerUser)*time.Second
}

// readWaiting reads the oldest held comment that is still fresh, once the gap is over.
func (cr *commentReader) readWaiting(account int64) {
	cr.mu.Lock()
	st := cr.state[account]
	if st == nil {
		cr.mu.Unlock()
		return
	}
	st.timer = nil
	now := time.Now()
	var pub func()
	for len(st.waiting) > 0 && pub == nil {
		h := st.waiting[0]
		st.waiting = st.waiting[1:]
		if now.Sub(h.at) > commentStale || !st.set.Enabled || cr.tooSoon(st, h.uid, now) {
			continue
		}
		pub = cr.readLocked(account, st, h.uid, h.name, h.text, now)
	}
	if len(st.waiting) > 0 {
		st.timer = time.AfterFunc(time.Duration(st.set.Gap)*time.Second, func() { cr.readWaiting(account) })
	} else {
		st.waiting = nil
	}
	cr.mu.Unlock()
	if pub != nil && cr.hasListener(account) {
		pub()
	}
}

// readLocked marks one comment as read and returns the call that sends it to the overlays
// (nil when nothing is left to read once emoji and filtered words are gone). cr.mu is held.
func (cr *commentReader) readLocked(account int64, st *commentState, uid, name, text string, now time.Time) func() {
	set := st.set
	spoken := commentText(set, st.filter, name, text)
	if spoken == "" {
		return nil
	}
	st.last = now
	if uid != "" {
		if len(st.viewers) > 2000 {
			st.viewers = map[string]time.Time{}
		}
		st.viewers[uid] = now
	}
	engine := set.Engine
	if engine == "elevenlabs" {
		if now.Sub(st.hour) > time.Hour {
			st.hour, st.inHour = now, 0
		}
		if st.inHour >= set.HourCap || !cr.api.voiceUsable(commentVoice(set, st.filter)) || cr.api.elevenPaused() {
			engine = "browser" // over the hour's budget, no ElevenLabs voice picked, or ElevenLabs refusing
		} else {
			st.inHour++
		}
	}
	filter := st.filter
	if engine == "elevenlabs" {
		// a few comments arriving together become one request: fewer parallel calls to ElevenLabs
		// (it allows only a few at once) and no pile of separate clips
		st.batch = append(st.batch, batchPiece{name: name, shown: text, spoken: spoken})
		if len(st.batch) >= commentBatchMax {
			return cr.takeBatch(account, st)
		}
		if st.bTimer == nil {
			st.bTimer = time.AfterFunc(commentBatchWait, func() { cr.flushBatch(account) })
		}
		return func() {} // sent with the batch
	}
	return func() { cr.api.publishComment(account, 0, set, filter, engine, name, text, spoken) }
}

// takeBatch empties the account's batch and returns the call that reads it. cr.mu is held.
func (cr *commentReader) takeBatch(account int64, st *commentState) func() {
	if st.bTimer != nil {
		st.bTimer.Stop()
		st.bTimer = nil
	}
	pieces := st.batch
	st.batch = nil
	if len(pieces) == 0 {
		return nil
	}
	set, filter := st.set, st.filter
	name, shown, spoken := joinBatch(pieces)
	return func() { cr.api.publishComment(account, 0, set, filter, "elevenlabs", name, shown, spoken) }
}

func (cr *commentReader) flushBatch(account int64) {
	cr.mu.Lock()
	var pub func()
	if st := cr.state[account]; st != nil {
		st.bTimer = nil
		pub = cr.takeBatch(account, st)
	}
	cr.mu.Unlock()
	if pub != nil && cr.hasListener(account) {
		pub()
	}
}

// joinBatch: one caption ("ani, budi" / "halo · mantap") and one sentence per comment, read in a row.
func joinBatch(pieces []batchPiece) (name, shown, spoken string) {
	if len(pieces) == 1 {
		return pieces[0].name, pieces[0].shown, pieces[0].spoken
	}
	names, texts, lines := make([]string, 0, len(pieces)), make([]string, 0, len(pieces)), make([]string, 0, len(pieces))
	for _, p := range pieces {
		names = append(names, p.name)
		texts = append(texts, p.shown)
		line := strings.TrimSpace(p.spoken)
		if r, _ := utf8.DecodeLastRuneInString(line); !strings.ContainsRune(".!?…", r) {
			line += "."
		}
		lines = append(lines, line)
	}
	return strings.Join(names, ", "), strings.Join(texts, " · "), strings.Join(lines, " ")
}

// publishComment sends one comment to the overlays, with an MP3 when it is read by ElevenLabs
// (and the free voice if that fails).
func (a *API) publishComment(accountID, overlayID int64, set commentTTSSettings, filter ttsSettings, engine, name, shown, spoken string) {
	data := map[string]any{
		"id": randomHex(6), "name": shorten(name, 40), "text": shorten(shown, 200), "speak": spoken,
		"engine": "browser", "volume": set.Volume, "rate": set.Speed, "at": time.Now().UnixMilli(),
		"where": set.PlayOn, "lang": set.Lang, "voice": set.Voice,
	}
	ev := overlay.Event{Type: "comment", Overlay: overlayID, Data: data}
	if engine != "elevenlabs" {
		a.hub.Publish(accountID, ev)
		return
	}
	go func() {
		if a.ttsLimit.Allow(fmt.Sprintf("ctts:%d", accountID)) {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			voice := commentVoice(set, filter)
			voice.Speed = clamp(set.Speed, 70, 120)
			var id string
			var err error
			// comments use at most 2 of ElevenLabs' parallel slots, so a donation is never stuck behind a busy chat
			select {
			case commentSlots <- struct{}{}:
				id, err = a.synthesize(ctx, accountID, voice, a.forModel(spoken))
				<-commentSlots
			case <-ctx.Done():
				err = errors.New("antrean suara komentar penuh")
			}
			cancel()
			if err != nil {
				log.Printf("tts komentar: %v", err)
				a.noteElevenErr(err)
			} else {
				data["engine"], data["tts"] = "elevenlabs", "/api/tts/"+id
			}
		}
		a.hub.Publish(accountID, ev)
	}()
}

// overlayHasComments reports whether a layout holds a "Suara komentar" widget.
func overlayHasComments(items json.RawMessage) bool {
	var list []struct {
		Type   string `json:"type"`
		Hidden bool   `json:"hidden"`
	}
	if json.Unmarshal(items, &list) != nil {
		return false
	}
	for _, it := range list {
		if it.Type == "comments" && !it.Hidden {
			return true
		}
	}
	return false
}

// noteCommentOverlay is called on every overlay poll: an open overlay with the widget keeps
// the TikTok LIVE reader on for its account while comment TTS is switched on.
func (a *API) noteCommentOverlay(o store.Overlay) {
	if a.comments == nil || !overlayHasComments(o.Items) {
		return
	}
	a.comments.listening(o.AccountID)
	if !a.loadCommentTTS(o.AccountID).Enabled {
		return
	}
	if ok, _ := a.live.available(); !ok {
		return
	}
	link, ok, err := a.store.LinkForAccount(o.AccountID)
	if err != nil || !ok {
		return
	}
	if user := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(link.TikTokUsername), "@")); user != "" {
		a.live.touch(o.AccountID, user)
	}
}

// ---------------------------------------------------------------- endpoints

// commentTTSPoll: GET /api/streamer/tts/comments/poll[?after=<n>]. The panel tab that plays
// (the one holding the music player lock) reads the comments aloud itself when PlayOn is
// "panel", so the browser source stays silent. Without after it only answers the cursor to
// start from. busy: a donation is being read out on the overlay, comments wait.
func (a *API) commentTTSPoll(w http.ResponseWriter, r *http.Request, acc store.Account) {
	set := a.loadCommentTTS(acc.ID)
	if !set.Enabled || set.PlayOn != "panel" {
		writeJSON(w, http.StatusOK, map[string]any{"on": false, "cursor": a.hub.Cursor(acc.ID), "events": []any{}})
		return
	}
	a.panelListening(acc.ID)
	raw := r.URL.Query().Get("after")
	after, err := strconv.ParseUint(raw, 10, 64)
	if raw == "" || err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"on": true, "cursor": a.hub.Cursor(acc.ID), "events": []any{}, "busy": a.music != nil && a.music.isDucked(acc.ID)})
		return
	}
	events, cursor, ok := a.hub.Poll(acc.ID, -1, after, liveWaitMax, r.Context().Done())
	if !ok {
		writeErr(w, http.StatusTooManyRequests, "terlalu banyak halaman terbuka")
		return
	}
	out := []json.RawMessage{}
	for _, e := range events {
		var head struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(e, &head) == nil && head.Type == "comment" {
			out = append(out, e)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"on": true, "cursor": cursor, "events": out, "busy": a.music != nil && a.music.isDucked(acc.ID)})
}

// panelListening: the panel plays the comments, so they are worth reading (and the TikTok
// reader stays on) even without an overlay holding the widget.
func (a *API) panelListening(accountID int64) {
	if a.comments == nil {
		return
	}
	a.comments.listening(accountID)
	if ok, _ := a.live.available(); !ok {
		return
	}
	link, ok, err := a.store.LinkForAccount(accountID)
	if err != nil || !ok {
		return
	}
	if user := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(link.TikTokUsername), "@")); user != "" {
		a.live.touch(accountID, user)
	}
}

func (a *API) commentTTSOut(set commentTTSSettings, accountID int64) map[string]any {
	donation := a.loadTTS(accountID)
	voice := commentVoice(set, donation)
	return map[string]any{
		"settings": set, "elevenReady": a.voiceUsable(voice), "voiceName": voice.VoiceName,
		"donationVoice": donation.VoiceName, "provider": a.cfg.TTSProvider,
		"liveReady": func() bool { ok, _ := a.live.available(); return ok }(),
	}
}

func (a *API) commentTTSGet(w http.ResponseWriter, r *http.Request, acc store.Account) {
	writeJSON(w, http.StatusOK, a.commentTTSOut(a.loadCommentTTS(acc.ID), acc.ID))
}

func (a *API) commentTTSSave(w http.ResponseWriter, r *http.Request, acc store.Account) {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	set := defaultCommentTTS()
	if !decodeJSON(w, r, &set) {
		return
	}
	if err := set.clean(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	raw, _ := json.Marshal(set)
	if err := a.store.SetCommentTTSSettings(acc.ID, raw); err != nil {
		a.storeErr(w, err, "pengaturan TTS komentar")
		return
	}
	if a.comments != nil {
		a.comments.forget(acc.ID) // new settings apply to the next comment
	}
	writeJSON(w, http.StatusOK, a.commentTTSOut(set, acc.ID))
}

// commentTTSTest reads a sample comment on the account's overlays with the settings sent
// (saved or not), so the streamer hears the result right away.
func (a *API) commentTTSTest(w http.ResponseWriter, r *http.Request, acc store.Account) {
	if !a.testLimit.Allow("ctest:" + strconv.FormatInt(acc.ID, 10)) {
		writeErr(w, http.StatusTooManyRequests, "terlalu sering, tunggu sebentar")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	var in struct {
		Settings commentTTSSettings `json:"settings"`
		Overlay  int64              `json:"overlay"`
	}
	in.Settings = defaultCommentTTS()
	if !decodeJSON(w, r, &in) {
		return
	}
	if err := in.Settings.clean(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	filter := a.loadTTS(acc.ID)
	name, msg := "budi_gaming", "Halo bang, semangat 100 persen live hari ini!"
	spoken := commentText(in.Settings, filter, name, msg)
	engine := in.Settings.Engine
	if engine == "elevenlabs" && !a.voiceUsable(commentVoice(in.Settings, filter)) {
		engine = "browser"
	}
	a.publishComment(acc.ID, 0, in.Settings, filter, engine, name, msg, spoken)
	writeJSON(w, http.StatusOK, map[string]any{"text": spoken, "engine": engine, "listening": a.comments != nil && a.comments.hasListener(acc.ID)})
}

// elevenPaused: ElevenLabs recently refused the key (unpaid invoice, bad key), so comments use
// the free voice straight away instead of waiting on a request that will fail again.
func (a *API) elevenPaused() bool {
	return time.Now().UnixNano() < a.elevenDownUntil.Load()
}

func (a *API) noteElevenErr(err error) {
	var e *elevenErr
	if errors.As(err, &e) && (e.status == http.StatusUnauthorized || e.status == http.StatusPaymentRequired) {
		a.elevenDownUntil.Store(time.Now().Add(elevenPauseFor).UnixNano())
	}
}
