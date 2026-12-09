package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"bloxvacuum-streamerpanel/internal/overlay"
	"bloxvacuum-streamerpanel/internal/store"
)

// Song requests from the TikTok LIVE chat.
//
//	!play judul - artis    !req judul - artis    !sr ...     (a YouTube or Spotify track link works too)
//	!batal                  the viewer takes back their own last request
//	!skip                   the streamer only: next song
//
// A request is looked up on YouTube with yt-dlp (a Spotify link is first turned into
// "artis - judul" from Spotify's public embed page, so no Spotify key is needed) and queued per
// account. The streamer's panel plays it in a floating YouTube embed (the mini player); the
// overlay's "Musik" widget only shows what plays. Spotify audio itself can only be played by a
// Premium listener's own Spotify app, never by a web page.
//
// The server keeps the clock. A song started at startedAt, so the panel and every overlay show
// the same second, a reloaded page carries on where it was, and the queue moves on by itself
// when the song's time is up even if the player never reports the end.

const (
	musicResolveFor  = 25 * time.Second // one lookup (yt-dlp + embed check) at most
	musicCacheFor    = 6 * time.Hour
	musicCacheMax    = 1000
	musicGrace       = 4 * time.Second // the server moves on this long after a song's end if no overlay said so
	musicSearchCount = 6
	musicHistoryMax  = 10
)

type musicSettings struct {
	Enabled     bool `json:"enabled"`
	MaxDuration int  `json:"maxDuration"` // seconds; longer videos are refused
	QueueMax    int  `json:"queueMax"`    // songs waiting, the playing one not counted
	PerUser     int  `json:"perUser"`     // songs one viewer may have waiting
	Cooldown    int  `json:"cooldown"`    // seconds between two accepted requests of one viewer
	Volume      int  `json:"volume"`
	Spotify     bool `json:"spotify"` // accept Spotify track links
	Links       bool `json:"links"`   // accept YouTube links
	Duck        bool `json:"duck"`    // quieter while a donation or comment is read out
	Autoplay    bool `json:"autoplay"` // nothing requested: go on with songs like the last one
	AutoCut     bool `json:"autoCut"`  // a request stops a recommended song at once
}

func defaultMusic() musicSettings {
	return musicSettings{MaxDuration: 420, QueueMax: 15, PerUser: 2, Cooldown: 30, Volume: 60, Spotify: true, Links: true, Duck: true, Autoplay: true, AutoCut: true}
}

func (s *musicSettings) clean() {
	s.MaxDuration = clamp(s.MaxDuration, 60, 1200)
	s.QueueMax = clamp(s.QueueMax, 1, 50)
	s.PerUser = clamp(s.PerUser, 1, 10)
	s.Cooldown = clamp(s.Cooldown, 0, 3600)
	s.Volume = clamp(s.Volume, 0, 100)
	// YouTube and Spotify links are always accepted (the panel no longer offers to turn them off)
	s.Links, s.Spotify = true, true
}

func (a *API) loadMusic(accountID int64) musicSettings {
	set := defaultMusic()
	raw, err := a.store.MusicSettings(accountID)
	if err != nil {
		log.Printf("music settings: %v", err)
		return set
	}
	if raw != nil {
		_ = json.Unmarshal(raw, &set)
	}
	set.clean()
	return set
}

// ---------------------------------------------------------------- commands

var musicRequestCmds = map[string]bool{"!play": true, "!req": true, "!request": true, "!sr": true, "!songrequest": true}

// parseMusicCommand splits "!play judul - artis" into ("play", "judul - artis"). Other comments
// give "". Only the first word decides, so "!PLAY" and "!play," work as well.
func parseMusicCommand(text string) (cmd, arg string) {
	text = strings.TrimSpace(text)
	if !strings.HasPrefix(text, "!") {
		return "", ""
	}
	head, rest, _ := strings.Cut(text, " ")
	head = strings.ToLower(strings.TrimRight(head, ",.:;"))
	rest = strings.TrimSpace(rest)
	switch {
	case musicRequestCmds[head]:
		return "play", rest
	case head == "!batal" || head == "!undo" || head == "!cancel":
		return "undo", ""
	case head == "!skip" || head == "!next":
		return "skip", ""
	}
	return "", ""
}

// ---------------------------------------------------------------- songs and lookups

type song struct {
	ID       string `json:"id"` // queue entry, not the video
	VideoID  string `json:"videoId"`
	Title    string `json:"title"`
	Channel  string `json:"channel"`
	Duration int    `json:"duration"` // seconds
	By       string `json:"by"`       // the requester's TikTok nickname
	Source   string `json:"source"`   // "search", "youtube" or "spotify"
	// from a Spotify link: the album cover and its main colour (#rrggbb), so the players can
	// look like the track the viewer linked; the sound still comes from the YouTube video
	Cover string `json:"cover,omitempty"`
	Tint  string `json:"tint,omitempty"`
	Auto  bool   `json:"auto,omitempty"` // picked by autoplay, not requested
	uid   string
}

var (
	reVideoID      = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)
	reSpotifyTrack = regexp.MustCompile(`(?:open\.spotify\.com/(?:intl-[a-zA-Z-]+/)?track/|spotify:track:)([A-Za-z0-9]{22})`)
	reSpotifyOther = regexp.MustCompile(`open\.spotify\.com/(?:intl-[a-zA-Z-]+/)?(album|playlist|artist|episode|show)/`)
	reSpotifyCover = regexp.MustCompile(`^https://(?:i\.scdn\.co|image-cdn-[a-z]{2}\.spotifycdn\.com)/image/[A-Za-z0-9]+$`)
	reNextData     = regexp.MustCompile(`(?s)<script id="__NEXT_DATA__" type="application/json">(.*?)</script>`)
	reNoise        = regexp.MustCompile(`(?i)\b(live|cover|karaoke|instrumental|remix|slowed|sped ?up|reverb|nightcore|8d|1 ?hour|full album|reaction|tutorial|mashup)\b`)
)

var errMusicNotFound = errors.New("lagu tidak ditemukan")

// userErr is a refusal that can be shown to the viewer as is.
type userErr struct{ msg string }

func (e userErr) Error() string { return e.msg }

func refuse(msg string) error { return userErr{msg} }

var musicHTTP = &http.Client{Timeout: 8 * time.Second}

// youtubeID reads the video id of a YouTube watch, youtu.be, shorts or music link ("" if none).
func youtubeID(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	host := strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
	var id string
	switch host {
	case "youtu.be":
		id = strings.Trim(u.Path, "/")
	case "youtube.com", "m.youtube.com", "music.youtube.com":
		if strings.HasPrefix(u.Path, "/shorts/") || strings.HasPrefix(u.Path, "/live/") {
			id = strings.Split(strings.Trim(u.Path, "/"), "/")[1]
		} else {
			id = u.Query().Get("v")
		}
	}
	if reVideoID.MatchString(id) {
		return id
	}
	return ""
}

func looksLikeLink(s string) bool {
	s = strings.ToLower(s)
	return strings.Contains(s, "http://") || strings.Contains(s, "https://") || strings.Contains(s, "www.") ||
		strings.Contains(s, ".com/") || strings.Contains(s, "spotify:")
}

type cachedSong struct {
	s   song
	err error
	at  time.Time
}

type musicResolver struct {
	path  string
	slots chan struct{} // yt-dlp processes at once, for every account together
	mu    sync.Mutex
	cache map[string]cachedSong
}

func newMusicResolver(path string) *musicResolver {
	return &musicResolver{path: path, slots: make(chan struct{}, 3), cache: map[string]cachedSong{}}
}

func (r *musicResolver) ready() bool {
	_, err := exec.LookPath(r.path)
	return err == nil
}

// resolve turns a request into one playable YouTube video no longer than maxDur seconds.
func (r *musicResolver) resolve(ctx context.Context, query string, set musicSettings) (song, error) {
	query = strings.TrimSpace(query)
	key := strings.ToLower(query) + "|" + strconv.Itoa(set.MaxDuration)
	r.mu.Lock()
	if c, ok := r.cache[key]; ok && time.Since(c.at) < musicCacheFor {
		r.mu.Unlock()
		return c.s, c.err
	}
	r.mu.Unlock()

	s, err := r.lookup(ctx, query, set)
	var ue userErr
	if err == nil || errors.As(err, &ue) { // timeouts and yt-dlp failures are tried again next time
		r.mu.Lock()
		if len(r.cache) >= musicCacheMax {
			r.cache = map[string]cachedSong{}
		}
		r.cache[key] = cachedSong{s, err, time.Now()}
		r.mu.Unlock()
	}
	return s, err
}

func (r *musicResolver) lookup(ctx context.Context, query string, set musicSettings) (song, error) {
	if m := reSpotifyTrack.FindStringSubmatch(query); m != nil {
		if !set.Spotify {
			return song{}, refuse("link Spotify tidak diterima")
		}
		return r.fromSpotify(ctx, m[1], set)
	}
	if reSpotifyOther.MatchString(query) {
		return song{}, refuse("kirim link satu lagu, bukan album/playlist")
	}
	low := strings.ToLower(query)
	if strings.Contains(low, "spotify.link/") || strings.Contains(low, "spoti.fi/") {
		if !set.Spotify {
			return song{}, refuse("link Spotify tidak diterima")
		}
		id, err := spotifyShortLink(ctx, query)
		if err != nil {
			return song{}, err
		}
		return r.fromSpotify(ctx, id, set)
	}
	if id := youtubeID(firstField(query)); id != "" {
		if !set.Links {
			return song{}, refuse("link YouTube tidak diterima, ketik judulnya")
		}
		return r.fromVideo(ctx, id, set)
	}
	if looksLikeLink(query) {
		return song{}, refuse("link itu tidak dikenal, ketik judul - artis")
	}
	if utf8.RuneCountInString(query) < 2 {
		return song{}, refuse("tulis judul lagunya, contoh !play Dan - Sheila on 7")
	}
	if utf8.RuneCountInString(query) > 120 {
		query = string([]rune(query)[:120])
	}
	s, err := r.search(ctx, query, 0, set)
	s.Source = "search"
	return s, err
}

func firstField(s string) string {
	if f := strings.Fields(s); len(f) > 0 {
		return f[0]
	}
	return ""
}

func spotifyShortLink(ctx context.Context, query string) (string, error) {
	raw := firstField(query[strings.Index(strings.ToLower(query), "http"):])
	u, err := url.Parse(raw)
	if err != nil || (u.Host != "spotify.link" && u.Host != "spoti.fi") {
		return "", refuse("link Spotify tidak dikenal")
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	req.Header.Set("User-Agent", "Mozilla/5.0")
	res, err := musicHTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 256<<10))
	for _, s := range []string{res.Request.URL.String(), string(body)} {
		if m := reSpotifyTrack.FindStringSubmatch(s); m != nil {
			return m[1], nil
		}
	}
	return "", refuse("link Spotify itu bukan lagu")
}

// fromSpotify reads the track's title and artists from Spotify's public embed page, then finds
// the same song on YouTube, preferring a video as long as the Spotify track.
func (r *musicResolver) fromSpotify(ctx context.Context, id string, set musicSettings) (song, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "https://open.spotify.com/embed/track/"+id, nil)
	req.Header.Set("User-Agent", "Mozilla/5.0")
	res, err := musicHTTP.Do(req)
	if err != nil {
		return song{}, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return song{}, refuse("lagu Spotify tidak ditemukan")
	}
	if res.StatusCode != http.StatusOK {
		return song{}, errors.New("spotify " + res.Status)
	}
	body, _ := io.ReadAll(io.LimitReader(res.Body, 2<<20))
	m := reNextData.FindSubmatch(body)
	if m == nil {
		return song{}, errors.New("spotify: halaman berubah")
	}
	var page struct {
		Props struct {
			PageProps struct {
				State struct {
					Data struct {
						Entity struct {
							Name     string `json:"name"`
							Duration int    `json:"duration"` // ms
							Artists  []struct {
								Name string `json:"name"`
							} `json:"artists"`
							Visual struct {
								Image []struct {
									URL      string `json:"url"`
									MaxWidth int    `json:"maxWidth"`
								} `json:"image"`
								Background struct {
									Red   int `json:"red"`
									Green int `json:"green"`
									Blue  int `json:"blue"`
								} `json:"backgroundBase"`
							} `json:"visualIdentity"`
						} `json:"entity"`
					} `json:"data"`
				} `json:"state"`
			} `json:"pageProps"`
		} `json:"props"`
	}
	if err := json.Unmarshal(m[1], &page); err != nil {
		return song{}, errors.New("spotify: halaman berubah")
	}
	e := page.Props.PageProps.State.Data.Entity
	if e.Name == "" {
		return song{}, refuse("lagu Spotify tidak ditemukan")
	}
	names := make([]string, 0, len(e.Artists))
	for _, ar := range e.Artists {
		names = append(names, ar.Name)
	}
	q := e.Name
	if len(names) > 0 {
		q = strings.Join(names, ", ") + " - " + e.Name
	}
	s, err := r.search(ctx, q, e.Duration/1000, set)
	if err != nil {
		return s, err
	}
	s.Source = "spotify"
	// shown as the Spotify track, not as the YouTube video that plays it
	s.Title = shorten(e.Name, 120)
	if len(names) > 0 {
		s.Channel = shorten(strings.Join(names, ", "), 80)
	}
	best := 0
	for _, im := range e.Visual.Image {
		// the 300 px one is enough; any other size beats none
		if reSpotifyCover.MatchString(im.URL) && (s.Cover == "" || absInt(im.MaxWidth-300) < absInt(best-300)) {
			s.Cover, best = im.URL, im.MaxWidth
		}
	}
	if s.Cover != "" {
		b := e.Visual.Background
		s.Tint = fmt.Sprintf("#%02x%02x%02x", clamp(b.Red, 0, 255), clamp(b.Green, 0, 255), clamp(b.Blue, 0, 255))
	}
	return s, nil
}

func absInt(n int) int {
	if n < 0 {
		return -n
	}
	return n
}

// fromVideo checks one linked video: its length, that it is not a live stream and that it may
// be embedded. A blocked yt-dlp (bot check on a server address) falls back to the title search.
func (r *musicResolver) fromVideo(ctx context.Context, id string, set musicSettings) (song, error) {
	var v struct {
		ID         string  `json:"id"`
		Title      string  `json:"title"`
		Channel    string  `json:"channel"`
		Uploader   string  `json:"uploader"`
		Duration   float64 `json:"duration"`
		IsLive     bool    `json:"is_live"`
		Embeddable *bool   `json:"playable_in_embed"`
	}
	out, err := r.run(ctx, "--no-playlist", "--skip-download", "-J", "--", "https://www.youtube.com/watch?v="+id)
	if err == nil && json.Unmarshal(out, &v) == nil && v.ID == id {
		if v.IsLive {
			return song{}, refuse("siaran live tidak bisa diputar")
		}
		if v.Embeddable != nil && !*v.Embeddable {
			return song{}, refuse("video itu tidak boleh diputar di luar YouTube")
		}
		if int(v.Duration) > set.MaxDuration {
			return song{}, refuse("lagu terlalu panjang (maks " + fmtMinutes(set.MaxDuration) + ")")
		}
		if v.Duration < 1 {
			return song{}, refuse("video itu tidak bisa diputar")
		}
		ch := v.Channel
		if ch == "" {
			ch = v.Uploader
		}
		return song{VideoID: id, Title: v.Title, Channel: ch, Duration: int(v.Duration), Source: "youtube"}, nil
	}
	if ctx.Err() != nil {
		return song{}, ctx.Err()
	}
	// yt-dlp could not open the video: find it by its title instead
	title, ok := embedTitle(ctx, id)
	if !ok {
		return song{}, refuse("video itu tidak bisa diputar")
	}
	s, err := r.search(ctx, title, 0, set)
	s.Source = "youtube"
	return s, err
}

// search asks YouTube (through yt-dlp, no API key) and picks the best video: not live, not too
// long, embeddable, and without "live/cover/remix…" unless the request asked for that. want is
// the expected length in seconds (from Spotify), 0 = unknown.
func (r *musicResolver) search(ctx context.Context, query string, want int, set musicSettings) (song, error) {
	out, err := r.run(ctx, "--flat-playlist", "-J", "ytsearch"+strconv.Itoa(musicSearchCount)+":"+query)
	if err != nil {
		return song{}, err
	}
	var res struct {
		Entries []struct {
			ID         string  `json:"id"`
			Title      string  `json:"title"`
			Channel    string  `json:"channel"`
			Uploader   string  `json:"uploader"`
			Duration   float64 `json:"duration"`
			LiveStatus string  `json:"live_status"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(out, &res); err != nil {
		return song{}, errors.New("yt-dlp: hasil tidak terbaca")
	}
	asked := reNoise.FindAllString(strings.ToLower(query), -1)
	type cand struct {
		s     song
		score int
	}
	var list []cand
	tooLong := false
	for i, e := range res.Entries {
		if !reVideoID.MatchString(e.ID) || e.Duration < 1 || e.LiveStatus == "is_live" || e.LiveStatus == "is_upcoming" {
			continue
		}
		if int(e.Duration) > set.MaxDuration {
			tooLong = true
			continue
		}
		score := 100 - i*8 // YouTube's own order counts most
		low := strings.ToLower(e.Title)
		for _, n := range reNoise.FindAllString(low, -1) {
			if !containsFold(asked, n) {
				score -= 30
			}
		}
		if strings.HasSuffix(e.Channel, " - Topic") || strings.Contains(low, "official") || strings.Contains(low, "lyric") || strings.Contains(low, "lirik") {
			score += 10
		}
		if want > 0 {
			d := int(e.Duration) - want
			if d < 0 {
				d = -d
			}
			switch {
			case d <= 5:
				score += 25
			case d <= 20:
				score += 10
			case d > 60:
				score -= 25
			}
		}
		ch := e.Channel
		if ch == "" {
			ch = e.Uploader
		}
		list = append(list, cand{song{VideoID: e.ID, Title: e.Title, Channel: ch, Duration: int(e.Duration)}, score})
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].score > list[j].score })
	for i, c := range list {
		if i >= 3 {
			break
		}
		if _, ok := embedTitle(ctx, c.s.VideoID); ok {
			return c.s, nil
		}
	}
	if tooLong && len(list) == 0 {
		return song{}, refuse("lagu terlalu panjang (maks " + fmtMinutes(set.MaxDuration) + ")")
	}
	return song{}, userErr{errMusicNotFound.Error()}
}

func containsFold(list []string, s string) bool {
	for _, x := range list {
		if strings.EqualFold(x, s) {
			return true
		}
	}
	return false
}

// embedTitle asks YouTube's oEmbed: 401/403/404 means the owner turned embedding off (or the
// video is gone), so the overlay's player could not play it. A network problem counts as fine.
func embedTitle(ctx context.Context, id string) (string, bool) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet,
		"https://www.youtube.com/oembed?format=json&url="+url.QueryEscape("https://www.youtube.com/watch?v="+id), nil)
	res, err := musicHTTP.Do(req)
	if err != nil {
		return "", true
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
		var o struct {
			Title string `json:"title"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&o)
		return o.Title, true
	case http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusBadRequest:
		return "", false
	}
	return "", true
}

// run starts yt-dlp with fixed options. The request text only ever reaches it as the part after
// "ytsearchN:" or as a rebuilt watch URL after "--", so it can never be read as an option.
func (r *musicResolver) run(ctx context.Context, args ...string) ([]byte, error) {
	select {
	case r.slots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-r.slots }()
	base := []string{"--ignore-config", "--no-warnings", "--no-progress", "--socket-timeout", "10"}
	cmd := exec.CommandContext(ctx, r.path, append(base, args...)...)
	out, err := cmd.Output()
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			return nil, errors.New("yt-dlp: " + shorten(strings.TrimSpace(string(ee.Stderr)), 200))
		}
		return nil, err
	}
	return out, nil
}

func fmtMinutes(sec int) string {
	if sec%60 == 0 {
		return strconv.Itoa(sec/60) + " menit"
	}
	return strconv.Itoa(sec/60) + ":" + leftPad(sec%60)
}

func leftPad(n int) string {
	if n < 10 {
		return "0" + strconv.Itoa(n)
	}
	return strconv.Itoa(n)
}

// ---------------------------------------------------------------- queue per account

type musicPlayer struct {
	set       musicSettings
	loadedAt  time.Time
	current   *song
	startedAt time.Time // when the current song would have started had it never been paused
	pausedAt  time.Time // zero = playing
	held      bool      // paused by a media share on the overlay, resumes when it ends
	ducked    bool      // a donation is being read out on the overlay: the panel plays quieter
	duckTimer *time.Timer
	holdTimer *time.Timer
	queue     []song
	history   []song
	timer     *time.Timer
	lastReq   map[string]time.Time // viewer -> last accepted request
	pending   map[string]bool      // viewer -> lookup running
	auto      []song               // autoplay: recommendations ready to play (see musicauto.go)
	recent    []string             // video ids played lately, so autoplay does not repeat them
	autoBusy  bool                 // recommendations are being fetched
	autoWant  bool                 // start one as soon as they arrive
	panelAt   time.Time            // last poll of a panel's mini player (autoplay only plays to it)
}

type musicBox struct {
	api      *API
	resolver *musicResolver
	mu       sync.Mutex
	players  map[int64]*musicPlayer
}

func (a *API) startMusic() {
	a.music = &musicBox{api: a, resolver: newMusicResolver(a.cfg.YtDlpPath), players: map[int64]*musicPlayer{}}
}

// player returns the account's queue with fresh settings. mb.mu is held.
func (mb *musicBox) player(accountID int64, set *musicSettings) *musicPlayer {
	p := mb.players[accountID]
	if p == nil {
		p = &musicPlayer{lastReq: map[string]time.Time{}, pending: map[string]bool{}}
		mb.players[accountID] = p
	}
	if set != nil {
		p.set, p.loadedAt = *set, time.Now()
	}
	return p
}

func (mb *musicBox) settings(accountID int64) musicSettings {
	mb.mu.Lock()
	p := mb.players[accountID]
	if p != nil && time.Since(p.loadedAt) < 10*time.Second {
		set := p.set
		mb.mu.Unlock()
		return set
	}
	mb.mu.Unlock()
	set := mb.api.loadMusic(accountID)
	mb.mu.Lock()
	mb.player(accountID, &set)
	mb.mu.Unlock()
	return set
}

func (p *musicPlayer) elapsed(now time.Time) time.Duration {
	if p.current == nil {
		return 0
	}
	if !p.pausedAt.IsZero() {
		return p.pausedAt.Sub(p.startedAt)
	}
	return now.Sub(p.startedAt)
}

type musicState struct {
	Enabled bool   `json:"enabled"`
	Current *song  `json:"current"`
	Elapsed int64  `json:"elapsed"` // ms into the current song when this was sent
	Paused  bool   `json:"paused"`
	Queue   []song `json:"queue"`
	History []song `json:"history,omitempty"`
	Volume  int    `json:"volume"`
	Duck    bool   `json:"duck"`
	Ducked  bool   `json:"ducked"` // quieter right now (only when Duck is on)
	// autoplay: on, and the song it plays next when nobody requests one
	Autoplay bool  `json:"autoplay"`
	AutoNext *song `json:"autoNext,omitempty"`
}

// snapshot is the player as overlays and the panel see it. mb.mu is held.
func (p *musicPlayer) snapshot(withHistory bool) musicState {
	st := musicState{Enabled: p.set.Enabled, Current: p.current, Paused: !p.pausedAt.IsZero(), Queue: append([]song{}, p.queue...),
		Volume: p.set.Volume, Duck: p.set.Duck, Ducked: p.set.Duck && p.ducked, Autoplay: p.set.Autoplay}
	if p.set.Autoplay && len(p.queue) == 0 {
		for i := range p.auto {
			if !p.played(p.auto[i].VideoID) {
				next := p.auto[i]
				st.AutoNext = &next
				break
			}
		}
	}
	if p.current != nil {
		st.Elapsed = p.elapsed(time.Now()).Milliseconds()
	}
	if withHistory {
		st.History = append([]song{}, p.history...)
	}
	return st
}

func (mb *musicBox) state(accountID int64, withHistory bool) musicState {
	set := mb.settings(accountID)
	mb.mu.Lock()
	defer mb.mu.Unlock()
	p := mb.player(accountID, nil)
	p.set = set
	return p.snapshot(withHistory)
}

// publish sends the player to every overlay of the account. mb.mu is held.
func (mb *musicBox) publish(accountID int64, p *musicPlayer) {
	mb.api.hub.Publish(accountID, overlay.Event{Type: "music", Data: p.snapshot(false)})
}

func (mb *musicBox) note(accountID int64, ok bool, by, title, reason string) {
	mb.api.hub.Publish(accountID, overlay.Event{Type: "musicNote", Data: map[string]any{
		"id": randomHex(6), "ok": ok, "by": shorten(by, 40), "title": shorten(title, 90), "reason": reason,
	}})
}

// advance starts the next waiting song (or stops). mb.mu is held.
func (mb *musicBox) advance(accountID int64, p *musicPlayer) {
	if p.timer != nil {
		p.timer.Stop()
		p.timer = nil
	}
	if p.current != nil {
		p.history = append([]song{*p.current}, p.history...)
		if len(p.history) > musicHistoryMax {
			p.history = p.history[:musicHistoryMax]
		}
	}
	p.current, p.pausedAt = nil, time.Time{}
	if len(p.queue) > 0 {
		s := p.queue[0]
		p.queue = p.queue[1:]
		p.current, p.startedAt = &s, time.Now()
		if p.held { // a media share is still playing: the next song waits at 0:00
			p.pausedAt = p.startedAt
		}
		mb.schedule(accountID, p)
		mb.started(accountID, p)
	} else {
		mb.autoNext(accountID, p, true) // nothing requested: a song like the last one
	}
	mb.publish(accountID, p)
}

// schedule arms the timer that moves on when the current song's time is up. mb.mu is held.
func (mb *musicBox) schedule(accountID int64, p *musicPlayer) {
	if p.timer != nil {
		p.timer.Stop()
		p.timer = nil
	}
	if p.current == nil || !p.pausedAt.IsZero() {
		return
	}
	id := p.current.ID
	left := time.Duration(p.current.Duration)*time.Second - p.elapsed(time.Now()) + musicGrace
	p.timer = time.AfterFunc(left, func() {
		mb.mu.Lock()
		defer mb.mu.Unlock()
		if q := mb.players[accountID]; q != nil && q.current != nil && q.current.ID == id && q.pausedAt.IsZero() {
			mb.advance(accountID, q)
		}
	})
}

// add queues a found song, starting it at once when nothing plays. mb.mu is held.
func (mb *musicBox) add(accountID int64, p *musicPlayer, s song) {
	s.ID = randomHex(6)
	p.queue = append(p.queue, s)
	// nothing plays, or only a recommendation that a request may cut short: the request now
	if p.current == nil || (p.current.Auto && p.set.AutoCut && len(p.queue) == 1) {
		mb.advance(accountID, p)
		return
	}
	mb.publish(accountID, p)
}

// check refuses a request before any lookup: switched off, queue full, too many waiting from
// this viewer, too soon after their last one. host skips the per-viewer limits. mb.mu is held.
func (p *musicPlayer) check(uid string, host bool, now time.Time) error {
	if !p.set.Enabled {
		return refuse("request lagu sedang ditutup")
	}
	if len(p.queue) >= p.set.QueueMax {
		return refuse("antrean penuh")
	}
	if host || uid == "" {
		return nil
	}
	if p.pending[uid] {
		return refuse("request sebelumnya masih dicari")
	}
	n := 0
	for _, s := range p.queue {
		if s.uid == uid {
			n++
		}
	}
	if n >= p.set.PerUser {
		return refuse("kamu sudah punya " + strconv.Itoa(n) + " lagu di antrean")
	}
	if t, ok := p.lastReq[uid]; ok && p.set.Cooldown > 0 && now.Sub(t) < time.Duration(p.set.Cooldown)*time.Second {
		left := time.Duration(p.set.Cooldown)*time.Second - now.Sub(t)
		return refuse("tunggu " + strconv.Itoa(int(left.Seconds())+1) + " detik lagi")
	}
	return nil
}

// duplicate: the same video is already playing or waiting. mb.mu is held.
func (p *musicPlayer) duplicate(videoID string) bool {
	if p.current != nil && p.current.VideoID == videoID {
		return true
	}
	for _, s := range p.queue {
		if s.VideoID == videoID {
			return true
		}
	}
	return false
}

// request looks a song up and queues it. It blocks for the lookup, so callers from the chat run
// it on its own goroutine. The refusal is returned and also shown on the overlays.
func (mb *musicBox) request(accountID int64, uid, name, query string, host bool) (song, error) {
	set := mb.settings(accountID)
	now := time.Now()
	mb.mu.Lock()
	p := mb.player(accountID, nil)
	if err := p.check(uid, host, now); err != nil {
		mb.mu.Unlock()
		return song{}, err
	}
	if uid != "" {
		p.pending[uid] = true
	}
	mb.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), musicResolveFor)
	s, err := mb.resolver.resolve(ctx, query, set)
	cancel()

	mb.mu.Lock()
	defer mb.mu.Unlock()
	p = mb.player(accountID, nil)
	delete(p.pending, uid)
	if err != nil {
		var ue userErr
		if !errors.As(err, &ue) {
			log.Printf("music: pencarian gagal: %v", err)
			return song{}, refuse("pencarian lagu gagal, coba lagi")
		}
		return song{}, err
	}
	if err := p.check(uid, host, time.Now()); err != nil { // the queue may have filled meanwhile
		return song{}, err
	}
	if p.duplicate(s.VideoID) {
		return song{}, refuse("lagu itu sudah ada di antrean")
	}
	s.By, s.uid = shorten(name, 40), uid
	if uid != "" {
		if len(p.lastReq) > 5000 {
			p.lastReq = map[string]time.Time{}
		}
		p.lastReq[uid] = time.Now()
	}
	mb.add(accountID, p, s)
	return s, nil
}

// take handles one live comment. It never blocks the comment loop.
func (mb *musicBox) take(m commentMsg) {
	var c struct {
		UID    string `json:"uid"`
		Handle string `json:"handle"`
		Name   string `json:"name"`
		Text   string `json:"text"`
	}
	if json.Unmarshal(m.line, &c) != nil {
		return
	}
	cmd, arg := parseMusicCommand(c.Text)
	if cmd == "" { // no overlay is needed: the panel's mini player plays when none is open
		return
	}
	host := c.Handle != "" && strings.EqualFold(c.Handle, m.user)
	name := c.Name
	if name == "" {
		name = "Penonton"
	}
	switch cmd {
	case "skip":
		if host {
			mb.control(m.account, "skip", "")
		}
	case "undo":
		mb.undo(m.account, c.UID)
	case "play":
		if arg == "" {
			mb.note(m.account, false, name, "", "tulis judulnya, contoh !play Dan - Sheila on 7")
			return
		}
		go func() {
			s, err := mb.request(m.account, c.UID, name, arg, host)
			if err != nil {
				mb.note(m.account, false, name, "", err.Error())
				return
			}
			mb.note(m.account, true, name, s.Title, "")
		}()
	}
}

// undo removes the viewer's newest waiting song.
func (mb *musicBox) undo(accountID int64, uid string) {
	if uid == "" {
		return
	}
	mb.mu.Lock()
	defer mb.mu.Unlock()
	p := mb.player(accountID, nil)
	for i := len(p.queue) - 1; i >= 0; i-- {
		if p.queue[i].uid == uid {
			s := p.queue[i]
			p.queue = append(p.queue[:i], p.queue[i+1:]...)
			mb.publish(accountID, p)
			mb.note(accountID, true, s.By, s.Title, "dibatalkan")
			return
		}
	}
}

// mediaHoldMax: a hold whose release never came (overlay closed mid-video) ends by itself.
const mediaHoldMax = 3 * time.Minute

// hold pauses the song while the overlay plays a donor's media share, so the two never play
// over each other; on=false resumes it from the same second. Several overlays may send the same
// hold and release; a song the streamer paused by hand stays paused.
func (mb *musicBox) hold(accountID int64, on bool) {
	mb.mu.Lock()
	defer mb.mu.Unlock()
	p := mb.player(accountID, nil)
	if on {
		if p.held {
			p.holdTimer.Reset(mediaHoldMax)
			return
		}
		if p.current == nil || !p.pausedAt.IsZero() {
			return
		}
		p.held, p.pausedAt = true, time.Now()
		p.holdTimer = time.AfterFunc(mediaHoldMax, func() { mb.hold(accountID, false) })
		mb.schedule(accountID, p)
		mb.publish(accountID, p)
		return
	}
	if !p.held {
		return
	}
	mb.release(p)
	if p.current != nil && !p.pausedAt.IsZero() {
		p.startedAt = p.startedAt.Add(time.Since(p.pausedAt))
		p.pausedAt = time.Time{}
		mb.schedule(accountID, p)
	}
	mb.publish(accountID, p)
}

// isDucked: the overlay is reading a donation out right now (whether or not the music ducks).
func (mb *musicBox) isDucked(accountID int64) bool {
	mb.mu.Lock()
	defer mb.mu.Unlock()
	p := mb.players[accountID]
	return p != nil && p.ducked
}

// duck: the overlay is reading a donation out (on) or done (off). The panel's player follows.
func (mb *musicBox) duck(accountID int64, on bool) {
	mb.mu.Lock()
	defer mb.mu.Unlock()
	p := mb.player(accountID, nil)
	if p.duckTimer != nil {
		p.duckTimer.Stop()
		p.duckTimer = nil
	}
	if on {
		p.duckTimer = time.AfterFunc(mediaHoldMax, func() { mb.duck(accountID, false) }) // a lost "off"
	}
	if p.ducked == on {
		return
	}
	p.ducked = on
	mb.publish(accountID, p)
}

// release forgets a media share's hold without resuming. mb.mu is held.
func (mb *musicBox) release(p *musicPlayer) {
	p.held = false
	if p.holdTimer != nil {
		p.holdTimer.Stop()
		p.holdTimer = nil
	}
}

// control runs a streamer action: skip, pause, resume, remove (id), top (id), clear.
func (mb *musicBox) control(accountID int64, action, id string) error {
	mb.mu.Lock()
	defer mb.mu.Unlock()
	p := mb.player(accountID, nil)
	if action == "pause" || action == "resume" {
		mb.release(p) // the streamer's own choice wins over a media share's hold
	}
	switch action {
	case "skip":
		mb.advance(accountID, p)
		return nil
	case "pause":
		if p.current != nil && p.pausedAt.IsZero() {
			p.pausedAt = time.Now()
			mb.schedule(accountID, p)
		}
	case "resume":
		if p.current != nil && !p.pausedAt.IsZero() {
			p.startedAt = p.startedAt.Add(time.Since(p.pausedAt))
			p.pausedAt = time.Time{}
			mb.schedule(accountID, p)
		} else if p.current == nil {
			mb.advance(accountID, p) // the next request, or autoplay when none waits
			return nil
		}
	case "remove", "top":
		i := -1
		for k, s := range p.queue {
			if s.ID == id {
				i = k
				break
			}
		}
		if i < 0 {
			return refuse("lagu tidak ada di antrean")
		}
		s := p.queue[i]
		p.queue = append(p.queue[:i], p.queue[i+1:]...)
		if action == "top" {
			p.queue = append([]song{s}, p.queue...)
		}
	case "clear":
		p.queue = nil
	default:
		return refuse("aksi tidak dikenal")
	}
	mb.publish(accountID, p)
	return nil
}

// finished is an overlay saying the song with this queue id ended or could not play. Several
// overlays report the same end; only the first one that matches the playing song moves on.
func (mb *musicBox) finished(accountID int64, id string, failed bool) {
	mb.mu.Lock()
	defer mb.mu.Unlock()
	p := mb.players[accountID]
	if p == nil || p.current == nil || p.current.ID != id || !p.pausedAt.IsZero() {
		return
	}
	if !failed && p.elapsed(time.Now()) < 5*time.Second {
		return // an "ended" right at the start is a page that loaded late, not a real end
	}
	s := *p.current
	mb.advance(accountID, p)
	if failed {
		mb.note(accountID, false, s.By, s.Title, "tidak bisa diputar, dilewati")
	}
}

func (mb *musicBox) forget(accountID int64) {
	mb.mu.Lock()
	if p := mb.players[accountID]; p != nil {
		p.loadedAt = time.Time{} // settings are read again on the next request
	}
	mb.mu.Unlock()
}

// noteMusicOverlay is called on every overlay poll: an open overlay with the widget keeps the
// TikTok LIVE reader on for its account while song requests are switched on. The overlay only
// shows the song; the panel's mini player is what plays it.
func (a *API) noteMusicOverlay(o store.Overlay) {
	if a.music == nil || !overlayHasType(o.Items, "music") {
		return
	}
	a.keepMusicLive(o.AccountID)
}

// keepMusicLive: the panel (which plays the songs) or an overlay showing them is open, so the
// TikTok LIVE reader stays on.
func (a *API) keepMusicLive(accountID int64) {
	if !a.music.settings(accountID).Enabled {
		return
	}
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

// ---------------------------------------------------------------- endpoints

func (a *API) musicOut(accountID int64) map[string]any {
	return map[string]any{
		"settings":  a.music.settings(accountID),
		"state":     a.music.state(accountID, true),
		"ready":     a.music.resolver.ready(),
		"liveReady": func() bool { ok, _ := a.live.available(); return ok }(),
	}
}

func (a *API) musicGet(w http.ResponseWriter, r *http.Request, acc store.Account) {
	// ?player=1: the panel is open with its mini player, which plays the songs; the chat is read.
	if r.URL.Query().Get("player") == "1" {
		a.keepMusicLive(acc.ID)
		a.music.panelOpen(acc.ID)
	}
	writeJSON(w, http.StatusOK, a.musicOut(acc.ID))
}

func (a *API) musicSave(w http.ResponseWriter, r *http.Request, acc store.Account) {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	set := defaultMusic()
	if !decodeJSON(w, r, &set) {
		return
	}
	set.clean()
	raw, _ := json.Marshal(set)
	if err := a.store.SetMusicSettings(acc.ID, raw); err != nil {
		a.storeErr(w, err, "pengaturan musik")
		return
	}
	a.music.forget(acc.ID)
	a.music.mu.Lock()
	p := a.music.player(acc.ID, &set)
	a.music.publish(acc.ID, p) // volume and ducking apply on the overlays at once
	a.music.mu.Unlock()
	writeJSON(w, http.StatusOK, a.musicOut(acc.ID))
}

func (a *API) musicControl(w http.ResponseWriter, r *http.Request, acc store.Account) {
	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	var in struct {
		Action string `json:"action"`
		ID     string `json:"id"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if err := a.music.control(acc.ID, in.Action, in.ID); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, a.musicOut(acc.ID))
}

// musicRequest is the streamer adding a song from the panel: no per-viewer limits, and the
// answer says right away whether it was found.
func (a *API) musicRequest(w http.ResponseWriter, r *http.Request, acc store.Account) {
	if !a.testLimit.Allow("music:" + strconv.FormatInt(acc.ID, 10)) {
		writeErr(w, http.StatusTooManyRequests, "terlalu sering, tunggu sebentar")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	var in struct {
		Query string `json:"query"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if strings.TrimSpace(in.Query) == "" {
		writeErr(w, http.StatusBadRequest, "isi judul lagu atau link")
		return
	}
	s, err := a.music.request(acc.ID, "", "Streamer", in.Query, true)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	out := a.musicOut(acc.ID)
	out["added"] = s
	writeJSON(w, http.StatusOK, out)
}

// musicPlayerEvent: the panel's mini player finished the song or could not play it.
func (a *API) musicPlayerEvent(w http.ResponseWriter, r *http.Request, acc store.Account) {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<10)
	var in struct {
		ID    string `json:"id"`
		Event string `json:"event"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	if in.Event == "ended" || in.Event == "error" {
		a.music.finished(acc.ID, in.ID, in.Event == "error")
	}
	w.WriteHeader(http.StatusNoContent)
}

// overlayMusicEvent: the overlay pauses the song around a donor's media share ("hold"/"release")
// and makes it quieter while a donation is read out ("duck"/"unduck").
func (a *API) overlayMusicEvent(w http.ResponseWriter, r *http.Request) {
	o, ok := a.overlayByToken(w, r)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<10)
	var in struct {
		ID    string `json:"id"`
		Event string `json:"event"` // "ended", "error", or "hold"/"release" around a media share
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	switch in.Event {
	case "ended", "error":
		a.music.finished(o.AccountID, in.ID, in.Event == "error")
	case "hold", "release":
		a.music.hold(o.AccountID, in.Event == "hold")
	case "duck", "unduck":
		a.music.duck(o.AccountID, in.Event == "duck")
	}
	w.WriteHeader(http.StatusNoContent)
}
