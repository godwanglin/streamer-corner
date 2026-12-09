package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"bloxvacuum-streamerpanel/internal/overlay"
	"bloxvacuum-streamerpanel/internal/store"
)

// Donation text-to-speech through ElevenLabs or Fish Audio (TTS_PROVIDER). When a donation comes in, the server turns the
// streamer's reading template into an MP3 once, keeps it for a couple of hours under a random
// id, and sends its URL with the donation so every open overlay plays the same file.

const (
	fishTTSURL    = "https://api.fish.audio/v1/tts"
	fishModelURL  = "https://api.fish.audio/model"
	fishCoverBase = "https://public-platform.r2.fish.audio/"
	ttsKeep       = 2 * time.Hour
	ttsMaxBytes   = 5 << 20
)

var (
	reVoiceID       = regexp.MustCompile(`^[A-Za-z0-9]{16,40}$`)
	reVoiceOwner    = regexp.MustCompile(`^[A-Za-z0-9]{1,80}$`)
	reTTSFile       = regexp.MustCompile(`^[a-f0-9]{32}$`)
	reURLText       = regexp.MustCompile(`(?i)\bhttps?://\S+|\bwww\.\S+`)
	reNonBracketTag = regexp.MustCompile(`<[^>]*>|\{[^}]*\}`)
	reTagText       = regexp.MustCompile(`\[[^\]]*\]|<[^>]*>|\{[^}]*\}`) // Fish emotion tags and markup a donor could slip in
	reSpaces        = regexp.MustCompile(`\s+`)
)

// Words left out of what is read aloud when the built-in filter is on.
var defaultBadWords = []string{
	"anjing", "anjg", "ajg", "anjir", "bangsat", "bgst", "babi", "kontol", "kntl", "memek", "mmk",
	"ngentot", "ngentod", "entot", "jancok", "jancuk", "jembut", "goblok", "goblog", "tolol", "bego",
	"asu", "bajingan", "kampret", "tai", "taik", "titit", "pepek", "lonte", "pelacur", "perek",
	"pantek", "puki", "pukimak", "fuck", "shit", "bitch",
}

type ttsSettings struct {
	Enabled       bool     `json:"enabled"`
	VoiceID       string   `json:"voiceId"`
	VoiceName     string   `json:"voiceName"`
	VoiceCover    string   `json:"voiceCover"`
	VoiceOwner    string   `json:"voiceOwner"`    // ElevenLabs library voices: who shared it
	VoiceProvider string   `json:"voiceProvider"` // which service the voice belongs to
	MinAmount     int64    `json:"minAmount"`
	Template      string   `json:"template"`
	MaxChars      int      `json:"maxChars"`
	Volume        int      `json:"volume"`
	Speed         int      `json:"speed"`
	ReadMedia     bool     `json:"readMedia"`
	DefaultFilter bool     `json:"defaultFilter"`
	AllowTags     bool     `json:"allowTags"` // donors may use safe [expression] tags
	BadWords      []string `json:"badWords"`
	Lang          string   `json:"lang,omitempty"` // ElevenLabs language to force ("" = from the text)
}

func defaultTTS() ttsSettings {
	return ttsSettings{
		MinAmount: 10000, Template: "{nama} donasi {nominal}. {pesan}", MaxChars: 200,
		Volume: 100, Speed: 85, ReadMedia: true, DefaultFilter: true, BadWords: []string{},
	}
}

func (s *ttsSettings) clean() error {
	if !reSpeechLang.MatchString(s.Lang) {
		s.Lang = ""
	}
	s.VoiceID = strings.TrimSpace(s.VoiceID)
	if s.VoiceID != "" && !reVoiceID.MatchString(s.VoiceID) {
		return errors.New("suara tidak valid")
	}
	s.VoiceName = strings.TrimSpace(s.VoiceName)
	if utf8.RuneCountInString(s.VoiceName) > 60 {
		s.VoiceName = string([]rune(s.VoiceName)[:60])
	}
	if !strings.HasPrefix(s.VoiceCover, "https://") || len(s.VoiceCover) > 400 {
		s.VoiceCover = ""
	}
	if s.VoiceOwner != "" && !reVoiceOwner.MatchString(s.VoiceOwner) {
		s.VoiceOwner = ""
	}
	if s.VoiceProvider != "fish" && s.VoiceProvider != "elevenlabs" {
		s.VoiceProvider = ""
	}
	if s.Enabled && s.VoiceID == "" {
		return errors.New("pilih suara dulu sebelum menyalakan TTS")
	}
	s.Template = strings.TrimSpace(s.Template)
	if s.Template == "" || utf8.RuneCountInString(s.Template) > 120 {
		return errors.New("format bacaan 1–120 karakter")
	}
	s.MinAmount = int64(clamp(int(s.MinAmount), 0, 100_000_000))
	s.MaxChars = clamp(s.MaxChars, 20, 300)
	s.Volume = clamp(s.Volume, 0, 100)
	s.Speed = clamp(s.Speed, 50, 200)
	if len(s.BadWords) > 200 {
		return errors.New("maksimal 200 kata di daftar filter")
	}
	words := make([]string, 0, len(s.BadWords))
	seen := map[string]bool{}
	for _, w := range s.BadWords {
		w = strings.ToLower(strings.TrimSpace(w))
		if w == "" || seen[w] {
			continue
		}
		if utf8.RuneCountInString(w) > 30 {
			return errors.New("kata filter maksimal 30 karakter")
		}
		seen[w] = true
		words = append(words, w)
	}
	s.BadWords = words
	return nil
}

func (a *API) loadTTS(accountID int64) ttsSettings {
	set := defaultTTS()
	raw, err := a.store.TTSSettings(accountID)
	if err != nil {
		log.Printf("tts settings: %v", err)
		return set
	}
	if raw != nil {
		_ = json.Unmarshal(raw, &set)
	}
	if set.BadWords == nil {
		set.BadWords = []string{}
	}
	return set
}

// ---------------------------------------------------------------- reading text

// spokenRupiah writes an amount the way a person says it: 50000 -> "lima puluh ribu rupiah".
// Fish's multilingual voices read digits in English, so every number goes out as words.
func spokenRupiah(n int64) string { return terbilang(n) + " rupiah" }

var satuan = []string{"", "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan", "sepuluh", "sebelas"}

// terbilang spells a whole number in Indonesian: 1500000 -> "satu juta lima ratus ribu".
func terbilang(n int64) string {
	if n == 0 {
		return "nol"
	}
	if n < 0 {
		if n == math.MinInt64 {
			return "" // -n would overflow back to itself and recurse forever
		}
		return "minus " + terbilang(-n)
	}
	return strings.TrimSpace(spell(n))
}

func spell(n int64) string {
	switch {
	case n < 12:
		return satuan[n]
	case n < 20:
		return satuan[n-10] + " belas"
	case n < 100:
		return join(satuan[n/10]+" puluh", spell(n%10))
	case n < 200:
		return join("seratus", spell(n-100))
	case n < 1000:
		return join(satuan[n/100]+" ratus", spell(n%100))
	case n < 2000:
		return join("seribu", spell(n-1000))
	case n < 1_000_000:
		return join(spell(n/1000)+" ribu", spell(n%1000))
	case n < 1_000_000_000:
		return join(spell(n/1_000_000)+" juta", spell(n%1_000_000))
	case n < 1_000_000_000_000:
		return join(spell(n/1_000_000_000)+" miliar", spell(n%1_000_000_000))
	default:
		return join(spell(n/1_000_000_000_000)+" triliun", spell(n%1_000_000_000_000))
	}
}

func join(a, b string) string {
	if b == "" {
		return a
	}
	return a + " " + b
}

var (
	// "Rp50.000", "rp 50,000", "Rp. 5000"
	reRupiahNum = regexp.MustCompile(`(?i)\brp\.?\s*(\d{1,3}(?:[.,]\d{3})+|\d+)(?:,-|,00)?`)
	// "50.000" or "1.500.000": Indonesian thousand separators
	reGroupedNum = regexp.MustCompile(`\d{1,3}(?:\.\d{3})+`)
	// "2,5" or "2.5": a decimal
	reDecimalNum = regexp.MustCompile(`(\d+)[.,](\d+)`)
	reDigits     = regexp.MustCompile(`\d+`)
)

func digitsToInt(s string) (int64, bool) {
	s = strings.NewReplacer(".", "", ",", "").Replace(s)
	if len(s) == 0 || len(s) > 15 {
		return 0, false
	}
	n, err := strconv.ParseInt(s, 10, 64)
	return n, err == nil
}

// spellDigitsSeparately reads "08123" or a very long number digit by digit.
func spellDigitsSeparately(s string) string {
	words := make([]string, 0, len(s))
	for _, r := range s {
		if r == '0' {
			words = append(words, "nol")
		} else {
			words = append(words, satuan[r-'0'])
		}
	}
	return strings.Join(words, " ")
}

// numbersToWords replaces every number in a text with Indonesian words.
func numbersToWords(s string) string {
	s = reRupiahNum.ReplaceAllStringFunc(s, func(m string) string {
		if n, ok := digitsToInt(reRupiahNum.FindStringSubmatch(m)[1]); ok {
			return " " + spokenRupiah(n) + " "
		}
		return m
	})
	s = reGroupedNum.ReplaceAllStringFunc(s, func(m string) string {
		if n, ok := digitsToInt(m); ok {
			return " " + terbilang(n) + " "
		}
		return m
	})
	s = reDecimalNum.ReplaceAllStringFunc(s, func(m string) string {
		p := reDecimalNum.FindStringSubmatch(m)
		if n, ok := digitsToInt(p[1]); ok && len(p[2]) <= 3 {
			return " " + terbilang(n) + " koma " + spellDigitsSeparately(p[2]) + " "
		}
		return m
	})
	s = reDigits.ReplaceAllStringFunc(s, func(m string) string {
		if len(m) > 1 && m[0] == '0' || len(m) > 15 {
			return " " + spellDigitsSeparately(m) + " "
		}
		n, _ := strconv.ParseInt(m, 10, 64)
		return " " + terbilang(n) + " "
	})
	return strings.TrimSpace(reSpaces.ReplaceAllString(s, " "))
}

// Expressions a donor may use in their message when the streamer allows it. Shouting,
// screaming and the like are left out on purpose.
var safeTags = []string{
	"happy", "sad", "excited", "laughing", "chuckling", "giggling", "sighing", "whispering", "surprised",
	"angry", "calm", "shy", "proud", "sarcastic", "crying", "confident", "curious", "nervous",
	"relieved", "disappointed", "embarrassed", "scared",
	// ElevenLabs v3 spellings
	"laughs", "chuckles", "giggles", "sighs", "whispers",
}

var reBracketTag = regexp.MustCompile(`\[([^\]]{1,30})\]`)

// keepSafeTags removes every [tag] except up to three from safeTags.
func keepSafeTags(s string) string {
	kept := 0
	return reBracketTag.ReplaceAllStringFunc(s, func(m string) string {
		tag := strings.ToLower(strings.TrimSpace(reBracketTag.FindStringSubmatch(m)[1]))
		for _, t := range safeTags {
			if tag == t && kept < 3 {
				kept++
				return " [" + t + "] "
			}
		}
		return " "
	})
}

// cleanSpoken tidies text from a donor: no links, no markup, no Fish tags unless allowTags
// (and then only the safe ones).
func cleanSpoken(s string, allowTags bool) string {
	s = reURLText.ReplaceAllString(s, " ")
	if allowTags {
		s = keepSafeTags(s)
		s = reNonBracketTag.ReplaceAllString(s, " ")
	} else {
		s = reTagText.ReplaceAllString(s, " ")
	}
	s = squeezeRepeats(s)
	return strings.TrimSpace(reSpaces.ReplaceAllString(s, " "))
}

// squeezeRepeats keeps at most three of the same character in a row: "aaaaaaaa" -> "aaa".
func squeezeRepeats(s string) string {
	var b strings.Builder
	var last rune
	run := 0
	for _, r := range s {
		if r == last {
			run++
		} else {
			last, run = r, 1
		}
		if run <= 3 {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func badWordFilter(set ttsSettings) *regexp.Regexp {
	words := append([]string{}, set.BadWords...)
	if set.DefaultFilter {
		words = append(words, defaultBadWords...)
	}
	if len(words) == 0 {
		return nil
	}
	parts := make([]string, len(words))
	for i, w := range words {
		parts[i] = regexp.QuoteMeta(w)
	}
	pattern := `(?i)\b(?:` + strings.Join(parts, "|") + `)\b`
	// compiled once per word list: comments ask for it many times a minute
	badWordMu.Lock()
	defer badWordMu.Unlock()
	if re, ok := badWordCache[pattern]; ok {
		return re
	}
	if len(badWordCache) >= 64 {
		clear(badWordCache)
	}
	re := regexp.MustCompile(pattern)
	badWordCache[pattern] = re
	return re
}

var (
	badWordMu    sync.Mutex
	badWordCache = map[string]*regexp.Regexp{}
)

// ttsText is what gets read for one donation, "" when there is nothing left to read.
func ttsText(set ttsSettings, name string, amount int64, message string) string {
	name = cleanSpoken(name, false)
	if utf8.RuneCountInString(name) > 40 {
		name = string([]rune(name)[:40])
	}
	if name == "" {
		name = "Seseorang"
	}
	r := strings.NewReplacer(
		"{nama}", name, "{nominal}", spokenRupiah(amount),
		"{angka}", terbilang(amount), "{pesan}", cleanSpoken(message, set.AllowTags),
	)
	text := r.Replace(set.Template)
	if f := badWordFilter(set); f != nil {
		text = f.ReplaceAllString(text, " ")
	}
	text = numbersToWords(text)
	text = strings.TrimSpace(reSpaces.ReplaceAllString(text, " "))
	text = strings.TrimRight(text, " .,") // a template ending in "{pesan}" with no message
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

// ---------------------------------------------------------------- Fish Audio

var fishClient = &http.Client{Timeout: 45 * time.Second} // ElevenLabs v3 can take ~15 s on a cold voice

func (a *API) ttsDir() string { return filepath.Join(a.cfg.DataDir, "tts") }

// synthesize asks Fish Audio for an MP3 and stores it; the result is the file id.
// speed is percent of normal talking speed; Fish slows the voice itself, which sounds far more
// natural than playing a fast reading back slower.
func (a *API) fishSynthesize(ctx context.Context, voiceID, text string, speed int) (string, error) {
	body, _ := json.Marshal(map[string]any{
		"text": text, "reference_id": voiceID, "format": "mp3",
		"prosody": map[string]any{"speed": float64(clamp(speed, 50, 200)) / 100},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, fishTTSURL, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+a.cfg.FishAPIKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("model", a.cfg.FishModel)
	res, err := fishClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		io.Copy(io.Discard, io.LimitReader(res.Body, 1<<16))
		return "", fmt.Errorf("fish tts: %s", res.Status)
	}
	return a.saveTTSAudio(res.Body)
}

// saveTTSAudio stores one generated MP3 under a random id and returns the id.
func (a *API) saveTTSAudio(body io.Reader) (string, error) {
	data, err := io.ReadAll(io.LimitReader(body, ttsMaxBytes+1))
	if err != nil {
		return "", err
	}
	if len(data) == 0 || len(data) > ttsMaxBytes {
		return "", errors.New("tts: ukuran audio tidak wajar")
	}
	if err := os.MkdirAll(a.ttsDir(), 0o755); err != nil {
		return "", err
	}
	id := randomHex(16)
	if err := os.WriteFile(filepath.Join(a.ttsDir(), id), data, 0o644); err != nil {
		return "", err
	}
	return id, nil
}

// ttsJanitor removes spoken donations after a while so the folder never grows.
func (a *API) ttsJanitor() {
	for {
		time.Sleep(10 * time.Minute)
		entries, err := os.ReadDir(a.ttsDir())
		if err != nil {
			continue
		}
		cutoff := time.Now().Add(-ttsKeep)
		for _, e := range entries {
			if info, err := e.Info(); err == nil && !e.IsDir() && info.ModTime().Before(cutoff) {
				os.Remove(filepath.Join(a.ttsDir(), e.Name()))
			}
		}
	}
}

// publishDonation sends a donation to the overlays, with its spoken version when the streamer
// turned TTS on. Making the audio takes a few seconds, so that happens off the webhook's path.
//
// The result says why a donation is not read ("" = it will be): "unavailable" (no key on the
// server), "off", "voice" (no voice for the service in use), "min", "media". A test donation is
// read whatever its amount, so the streamer can hear it straight away.
func (a *API) publishDonation(accountID, overlayID int64, data map[string]any, test bool) string {
	ev := overlay.Event{Type: "donation", Overlay: overlayID, Data: data}
	set := a.loadTTS(accountID)
	amount, _ := data["amount"].(int64)
	media, _ := data["mediaUrl"].(string)
	reason := ""
	switch {
	case !a.ttsReady():
		reason = "unavailable"
	case !set.Enabled:
		reason = "off"
	case !a.voiceUsable(set):
		reason = "voice"
	case amount < set.MinAmount && !test:
		reason = "min"
	case media != "" && !set.ReadMedia:
		reason = "media"
	}
	if reason != "" {
		a.hub.Publish(accountID, ev)
		return reason
	}
	name, _ := data["name"].(string)
	message, _ := data["message"].(string)
	text := a.forModel(ttsText(set, name, amount, message))
	go func() {
		if text != "" && a.ttsLimit.Allow(fmt.Sprintf("tts:%d", accountID)) {
			ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
			id, err := a.synthesize(ctx, accountID, set, text)
			cancel()
			if err != nil {
				log.Printf("tts: %v", err)
			} else {
				data["tts"] = "/api/tts/" + id
				data["ttsVolume"] = set.Volume
			}
		}
		a.hub.Publish(accountID, ev)
	}()
	return ""
}

// ---------------------------------------------------------------- endpoints

func (a *API) ttsSettingsGet(w http.ResponseWriter, r *http.Request, acc store.Account) {
	writeJSON(w, http.StatusOK, map[string]any{
		"settings": a.loadTTS(acc.ID), "available": a.ttsReady(), "provider": a.cfg.TTSProvider, "tags": a.modelTakesTags(),
		"defaultBadWords": defaultBadWords, "safeTags": safeTags,
	})
}

func (a *API) ttsSettingsSave(w http.ResponseWriter, r *http.Request, acc store.Account) {
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	set := defaultTTS()
	if !decodeJSON(w, r, &set) {
		return
	}
	if err := set.clean(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	raw, _ := json.Marshal(set)
	if err := a.store.SetTTSSettings(acc.ID, raw); err != nil {
		a.storeErr(w, err, "pengaturan TTS")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"settings": set, "available": a.ttsReady(), "provider": a.cfg.TTSProvider, "tags": a.modelTakesTags(), "defaultBadWords": defaultBadWords, "safeTags": safeTags})
}

type voiceOut struct {
	Provider  string   `json:"provider"`
	Owner     string   `json:"owner,omitempty"`
	Traits    []string `json:"traits,omitempty"` // gender, age, accent, use
	ID        string   `json:"id"`
	Title     string   `json:"title"`
	Desc      string   `json:"desc"`
	Cover     string   `json:"cover"`
	Languages []string `json:"languages"`
	Author    string   `json:"author"`
	Sample    string   `json:"sample"`
	Uses      int      `json:"uses"`
	Likes     int      `json:"likes"`
}

// ttsVoices searches Fish Audio's public voice library for the voice picker.
func (a *API) ttsVoices(w http.ResponseWriter, r *http.Request, acc store.Account) {
	if !a.ttsReady() {
		writeErr(w, http.StatusServiceUnavailable, "TTS belum diaktifkan di server")
		return
	}
	if !a.searchLimit.Allow("voice:" + acc.Username) {
		writeErr(w, http.StatusTooManyRequests, "terlalu cepat, tunggu sebentar")
		return
	}
	if a.cfg.TTSProvider == "elevenlabs" {
		a.elevenVoices(w, r)
		return
	}
	q := r.URL.Query()
	params := url.Values{}
	params.Set("page_size", "12")
	page := clamp(atoiDefault(q.Get("page"), 1), 1, 50)
	params.Set("page_number", strconv.Itoa(page))
	if t := strings.TrimSpace(q.Get("q")); t != "" {
		if utf8.RuneCountInString(t) > 60 {
			t = string([]rune(t)[:60])
		}
		params.Set("title", t)
	}
	switch lang := q.Get("lang"); lang {
	case "id", "en", "ja", "zh", "ko", "ms":
		params.Set("language", lang)
	}
	switch sort := q.Get("sort"); sort {
	case "task_count", "created_at":
		params.Set("sort_by", sort)
	default:
		params.Set("sort_by", "score")
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, fishModelURL+"?"+params.Encode(), nil)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "gagal")
		return
	}
	req.Header.Set("Authorization", "Bearer "+a.cfg.FishAPIKey)
	res, err := fishClient.Do(req)
	if err != nil {
		log.Printf("fish voices: %v", err)
		writeErr(w, http.StatusBadGateway, "gagal menghubungi Fish Audio, coba lagi")
		return
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		log.Printf("fish voices: %s", res.Status)
		writeErr(w, http.StatusBadGateway, "Fish Audio menolak pencarian, coba lagi")
		return
	}
	var in struct {
		Total   int   `json:"total"`
		HasMore *bool `json:"has_more"`
		Items   []struct {
			ID          string   `json:"_id"`
			Type        string   `json:"type"`
			State       string   `json:"state"`
			Title       string   `json:"title"`
			Description string   `json:"description"`
			CoverImage  string   `json:"cover_image"`
			Languages   []string `json:"languages"`
			TaskCount   int      `json:"task_count"`
			LikeCount   int      `json:"like_count"`
			Author      struct {
				Nickname string `json:"nickname"`
			} `json:"author"`
			Samples []struct {
				Audio string `json:"audio"`
			} `json:"samples"`
		} `json:"items"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&in); err != nil {
		writeErr(w, http.StatusBadGateway, "jawaban Fish Audio tidak terbaca")
		return
	}
	out := make([]voiceOut, 0, len(in.Items))
	for _, m := range in.Items {
		if !reVoiceID.MatchString(m.ID) || m.Type != "tts" || (m.State != "" && m.State != "trained") {
			continue
		}
		v := voiceOut{Provider: "fish", ID: m.ID, Title: m.Title, Desc: m.Description, Languages: m.Languages, Author: m.Author.Nickname, Uses: m.TaskCount, Likes: m.LikeCount}
		if utf8.RuneCountInString(v.Desc) > 160 {
			v.Desc = string([]rune(v.Desc)[:160]) + "…"
		}
		if m.CoverImage != "" && !strings.Contains(m.CoverImage, "://") {
			v.Cover = fishCoverBase + strings.TrimPrefix(m.CoverImage, "/")
		}
		if len(m.Samples) > 0 && strings.HasPrefix(m.Samples[0].Audio, "https://") {
			v.Sample = m.Samples[0].Audio
		}
		out = append(out, v)
	}
	hasMore := page*12 < in.Total
	if in.HasMore != nil {
		hasMore = *in.HasMore
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": out, "page": page, "hasMore": hasMore, "total": in.Total})
}

// The donation the preview reads, so the streamer hears exactly what a live donation sounds like.
const (
	previewName    = "budi"
	previewAmount  = 50000
	previewMessage = "Semangat terus streamingnya bang!"
)

// ttsPreview reads the sample donation with the settings on screen (saved or not).
func (a *API) ttsPreview(w http.ResponseWriter, r *http.Request, acc store.Account) {
	if !a.ttsReady() {
		writeErr(w, http.StatusServiceUnavailable, "TTS belum diaktifkan di server")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	set := defaultTTS()
	if !decodeJSON(w, r, &set) {
		return
	}
	set.Enabled = false // only the reading matters here
	if err := set.clean(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !a.voiceUsable(set) {
		writeErr(w, http.StatusBadRequest, "pilih suara dulu")
		return
	}
	text := a.forModel(ttsText(set, previewName, previewAmount, previewMessage))
	if text == "" {
		writeErr(w, http.StatusBadRequest, "format bacaan menghasilkan teks kosong")
		return
	}
	if !a.ttsLimit.Allow(fmt.Sprintf("tts:%d", acc.ID)) {
		writeErr(w, http.StatusTooManyRequests, "terlalu sering, tunggu sebentar")
		return
	}
	// generating can take longer than the server's write timeout allows by default
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(55 * time.Second))
	ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
	defer cancel()
	id, err := a.synthesize(ctx, acc.ID, set, text)
	if err != nil {
		log.Printf("tts preview: %v", err)
		writeErr(w, http.StatusBadGateway, "layanan TTS gagal membuat suara, coba lagi atau pilih suara lain")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"url": "/api/tts/" + id, "text": text})
}

func (a *API) serveTTS(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !reTTSFile.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(filepath.Join(a.ttsDir(), id))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "audio/mpeg")
	h.Set("Cache-Control", "private, max-age=7200")
	h.Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", info.ModTime(), f)
}

func atoiDefault(s string, d int) int {
	if n, err := strconv.Atoi(s); err == nil {
		return n
	}
	return d
}
