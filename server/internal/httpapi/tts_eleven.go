package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// ElevenLabs text-to-speech and voice search, and the switch between it and Fish Audio.

const elevenBase = "https://api.elevenlabs.io"

// ttsReady: the chosen service has a key.
func (a *API) ttsReady() bool {
	if a.cfg.TTSProvider == "fish" {
		return a.cfg.FishAPIKey != ""
	}
	return a.cfg.ElevenAPIKey != ""
}

// voiceUsable: a voice is picked and it belongs to the service in use (a Fish voice id means
// nothing to ElevenLabs, so switching services asks the streamer to pick again).
func (a *API) voiceUsable(set ttsSettings) bool {
	provider := set.VoiceProvider
	if provider == "" {
		provider = "fish" // saved before ElevenLabs existed
	}
	return a.ttsReady() && set.VoiceID != "" && provider == a.cfg.TTSProvider
}

// modelTakesTags: the model understands [excited]-style expressions. Other ElevenLabs models
// may read the brackets out loud, so the tags are dropped for them unless ELEVENLABS_TAGS=1.
func (a *API) modelTakesTags() bool {
	return a.cfg.TTSProvider == "fish" || a.cfg.ElevenTags || strings.HasPrefix(a.cfg.ElevenModel, "eleven_v3")
}

func (a *API) forModel(text string) string {
	if a.modelTakesTags() {
		return text
	}
	return strings.TrimSpace(reSpaces.ReplaceAllString(reBracketTag.ReplaceAllString(text, " "), " "))
}

// synthesize makes the MP3 for one reading with the account's voice; the result is the file id.
func (a *API) synthesize(ctx context.Context, accountID int64, set ttsSettings, text string) (string, error) {
	if a.cfg.TTSProvider == "fish" {
		return a.fishSynthesize(ctx, set.VoiceID, text, set.Speed)
	}
	return a.elevenSynthesize(ctx, accountID, set, text)
}

// ---------------------------------------------------------------- speech

type elevenErr struct {
	status int
	body   string
}

func (e *elevenErr) Error() string { return fmt.Sprintf("elevenlabs %d: %s", e.status, e.body) }

// elevenSlots: ElevenLabs refuses more than a few requests at once per subscription (429
// concurrent_limit_exceeded; 3 on the current plan). Busy chat no longer fires them all together:
// the rest wait here for a free slot, as long as their context allows.
var elevenSlots = make(chan struct{}, 3)

func (a *API) elevenCall(ctx context.Context, voiceID, text, lang string, speed int, withSettings bool) (string, error) {
	for try := 0; ; try++ {
		select {
		case elevenSlots <- struct{}{}:
		case <-ctx.Done():
			return "", ctx.Err()
		}
		id, err := a.elevenCallOnce(ctx, voiceID, text, lang, speed, withSettings)
		<-elevenSlots
		// still too many at once (another server on the same key): wait a moment and try again
		var e *elevenErr
		if try < 3 && errors.As(err, &e) && e.status == http.StatusTooManyRequests && strings.Contains(e.body, "concurrent") {
			select {
			case <-time.After(time.Duration(600*(try+1)) * time.Millisecond):
				continue
			case <-ctx.Done():
				return "", err
			}
		}
		return id, err
	}
}

func (a *API) elevenCallOnce(ctx context.Context, voiceID, text, lang string, speed int, withSettings bool) (string, error) {
	payload := map[string]any{"text": text, "model_id": a.cfg.ElevenModel}
	if lang != "" {
		payload["language_code"] = lang // read as this language even when the text looks like another
	}
	if withSettings {
		// ElevenLabs accepts roughly 0.7–1.2 times normal speed
		payload["voice_settings"] = map[string]any{"speed": float64(clamp(speed, 70, 120)) / 100}
	}
	body, _ := json.Marshal(payload)
	u := elevenBase + "/v1/text-to-speech/" + url.PathEscape(voiceID) + "?output_format=mp3_44100_128"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("xi-api-key", a.cfg.ElevenAPIKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "audio/mpeg")
	res, err := fishClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 400))
		return "", &elevenErr{res.StatusCode, strings.TrimSpace(string(msg))}
	}
	return a.saveTTSAudio(res.Body)
}

func retryable(err error) (*elevenErr, bool) {
	var e *elevenErr
	if !errors.As(err, &e) {
		return nil, false
	}
	// a bad key, no credits or rate limits won't get better by asking differently
	return e, e.status >= 400 && e.status < 500 && e.status != 401 && e.status != 402 && e.status != 429
}

func (a *API) elevenSynthesize(ctx context.Context, accountID int64, set ttsSettings, text string) (string, error) {
	id, err := a.elevenCall(ctx, set.VoiceID, text, set.Lang, set.Speed, true)
	if err == nil {
		return id, nil
	}
	e, ok := retryable(err)
	if !ok {
		return "", err
	}
	voiceID := set.VoiceID
	// A Voice Library voice may first have to be added to the account.
	if set.VoiceOwner != "" && (e.status == 400 || e.status == 404) && strings.Contains(strings.ToLower(e.body), "voice") {
		if added, addErr := a.elevenAddVoice(ctx, set); addErr == nil {
			voiceID = added
			a.rememberVoiceID(accountID, set.VoiceID, added)
			if id, err = a.elevenCall(ctx, voiceID, text, set.Lang, set.Speed, true); err == nil {
				return id, nil
			}
		} else {
			log.Printf("elevenlabs add voice: %v", addErr)
		}
	}
	// some models refuse voice_settings; try once more without them
	if _, ok := retryable(err); ok {
		return a.elevenCall(ctx, voiceID, text, set.Lang, set.Speed, false)
	}
	return "", err
}

func (a *API) elevenAddVoice(ctx context.Context, set ttsSettings) (string, error) {
	name := set.VoiceName
	if name == "" {
		name = "Suara donasi"
	}
	body, _ := json.Marshal(map[string]any{"new_name": name})
	u := elevenBase + "/v1/voices/add/" + url.PathEscape(set.VoiceOwner) + "/" + url.PathEscape(set.VoiceID)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("xi-api-key", a.cfg.ElevenAPIKey)
	req.Header.Set("Content-Type", "application/json")
	res, err := fishClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 400))
		return "", &elevenErr{res.StatusCode, strings.TrimSpace(string(msg))}
	}
	var out struct {
		VoiceID string `json:"voice_id"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&out); err != nil || !reVoiceID.MatchString(out.VoiceID) {
		return "", errors.New("elevenlabs add voice: jawaban tidak terbaca")
	}
	return out.VoiceID, nil
}

// rememberVoiceID keeps the account's copy of a library voice, so it is added only once.
func (a *API) rememberVoiceID(accountID int64, oldID, newID string) {
	if oldID == newID {
		return
	}
	// the comment TTS may use the same library voice, or its own
	if c := a.loadCommentTTS(accountID); c.VoiceID == oldID {
		c.VoiceID, c.VoiceOwner = newID, ""
		if raw, err := json.Marshal(c); err == nil {
			if err := a.store.SetCommentTTSSettings(accountID, raw); err != nil {
				log.Printf("comment tts settings: %v", err)
			}
		}
		if a.comments != nil {
			a.comments.forget(accountID)
		}
	}
	set := a.loadTTS(accountID)
	if set.VoiceID != oldID {
		return
	}
	set.VoiceID, set.VoiceOwner = newID, ""
	if raw, err := json.Marshal(set); err == nil {
		if err := a.store.SetTTSSettings(accountID, raw); err != nil {
			log.Printf("tts settings: %v", err)
		}
	}
}

// ---------------------------------------------------------------- voice search

func (a *API) elevenGet(r *http.Request, path string, params url.Values, out any) error {
	u := elevenBase + path
	if len(params) > 0 {
		u += "?" + params.Encode()
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("xi-api-key", a.cfg.ElevenAPIKey)
	res, err := fishClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 400))
		return &elevenErr{res.StatusCode, strings.TrimSpace(string(msg))}
	}
	return json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(out)
}

func shorten(s string, n int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) > n {
		return string([]rune(s)[:n]) + "…"
	}
	return s
}

func traits(parts ...string) []string {
	out := []string{}
	for _, p := range parts {
		p = strings.TrimSpace(strings.ReplaceAll(p, "_", " "))
		if p != "" && len(out) < 4 {
			out = append(out, p)
		}
	}
	return out
}

// elevenVoices searches the ElevenLabs Voice Library, or lists the account's own voices with
// ?source=mine.
func (a *API) elevenVoices(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	fail := func(err error) {
		log.Printf("elevenlabs voices: %v", err)
		msg := "gagal menghubungi ElevenLabs, coba lagi"
		if e, ok := err.(*elevenErr); ok && e.status == 401 {
			msg = "API key ElevenLabs ditolak, cek lagi di .env"
		}
		writeErr(w, http.StatusBadGateway, msg)
	}

	if q.Get("source") == "mine" {
		var in struct {
			Voices []struct {
				VoiceID     string            `json:"voice_id"`
				Name        string            `json:"name"`
				Category    string            `json:"category"`
				Description string            `json:"description"`
				PreviewURL  string            `json:"preview_url"`
				Labels      map[string]string `json:"labels"`
			} `json:"voices"`
		}
		if err := a.elevenGet(r, "/v1/voices", nil, &in); err != nil {
			fail(err)
			return
		}
		search := strings.ToLower(strings.TrimSpace(q.Get("q")))
		out := []voiceOut{}
		for _, v := range in.Voices {
			if !reVoiceID.MatchString(v.VoiceID) {
				continue
			}
			if search != "" && !strings.Contains(strings.ToLower(v.Name+" "+v.Description), search) {
				continue
			}
			item := voiceOut{
				Provider: "elevenlabs", ID: v.VoiceID, Title: v.Name, Desc: shorten(v.Description, 160),
				Author: v.Category, Traits: traits(v.Labels["gender"], v.Labels["age"], v.Labels["accent"], v.Labels["use_case"]),
			}
			if strings.HasPrefix(v.PreviewURL, "https://") {
				item.Sample = v.PreviewURL
			}
			out = append(out, item)
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": out, "page": 1, "hasMore": false, "total": len(out)})
		return
	}

	page := clamp(atoiDefault(q.Get("page"), 1), 1, 50)
	params := url.Values{}
	params.Set("page_size", "12")
	params.Set("page", strconv.Itoa(page-1)) // ElevenLabs counts pages from 0
	if t := strings.TrimSpace(q.Get("q")); t != "" {
		params.Set("search", shorten(t, 60))
	}
	switch lang := q.Get("lang"); lang {
	case "id", "en", "ja", "ko", "ms", "zh":
		params.Set("language", lang)
	}
	switch g := q.Get("gender"); g {
	case "male", "female":
		params.Set("gender", g)
	}
	switch q.Get("sort") {
	case "task_count":
		params.Set("sort", "usage_character_count_1y")
	case "created_at":
		params.Set("sort", "created_date")
	default:
		params.Set("sort", "trending")
	}
	var in struct {
		HasMore bool `json:"has_more"`
		Voices  []struct {
			PublicOwnerID     string `json:"public_owner_id"`
			VoiceID           string `json:"voice_id"`
			Name              string `json:"name"`
			Description       string `json:"description"`
			PreviewURL        string `json:"preview_url"`
			ImageURL          string `json:"image_url"`
			Language          string `json:"language"`
			Accent            string `json:"accent"`
			Gender            string `json:"gender"`
			Age               string `json:"age"`
			UseCase           string `json:"use_case"`
			ClonedByCount     int    `json:"cloned_by_count"`
			Usage1Y           int    `json:"usage_character_count_1y"`
			VerifiedLanguages []struct {
				Language   string `json:"language"`
				PreviewURL string `json:"preview_url"`
			} `json:"verified_languages"`
		} `json:"voices"`
	}
	if err := a.elevenGet(r, "/v1/shared-voices", params, &in); err != nil {
		fail(err)
		return
	}
	want := params.Get("language")
	out := make([]voiceOut, 0, len(in.Voices))
	for _, v := range in.Voices {
		if !reVoiceID.MatchString(v.VoiceID) {
			continue
		}
		item := voiceOut{
			Provider: "elevenlabs", Owner: v.PublicOwnerID, ID: v.VoiceID, Title: v.Name, Desc: shorten(v.Description, 160),
			Uses: v.ClonedByCount, Traits: traits(v.Gender, v.Age, v.Accent, v.UseCase),
		}
		if !reVoiceOwner.MatchString(item.Owner) {
			item.Owner = ""
		}
		if strings.HasPrefix(v.ImageURL, "https://") {
			item.Cover = v.ImageURL
		}
		langs := map[string]bool{}
		if v.Language != "" {
			langs[v.Language] = true
			item.Languages = append(item.Languages, v.Language)
		}
		for _, l := range v.VerifiedLanguages {
			if l.Language != "" && !langs[l.Language] {
				langs[l.Language] = true
				item.Languages = append(item.Languages, l.Language)
			}
			// prefer the sample in the language being searched
			if want != "" && l.Language == want && strings.HasPrefix(l.PreviewURL, "https://") && item.Sample == "" {
				item.Sample = l.PreviewURL
			}
		}
		if item.Sample == "" && strings.HasPrefix(v.PreviewURL, "https://") {
			item.Sample = v.PreviewURL
		}
		out = append(out, item)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": out, "page": page, "hasMore": in.HasMore, "total": len(out)})
}
