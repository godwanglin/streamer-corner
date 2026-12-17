// Package config reads the bridge settings from environment variables (or a .env file).
package config

import (
	"bufio"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	RobloxAPIKey       string
	UniverseID         string
	BridgeKey          string
	TikTokClientSecret string
	Host               string // listen address; 127.0.0.1 behind a reverse proxy, empty = all interfaces
	Port               string
	AllowedOrigin      string
	DataDir            string

	// How long a game server stays "online" without a heartbeat.
	PresenceTTL time.Duration
	// How long a delivered gift is remembered for de-duplication.
	GiftTTL time.Duration
	// A long-poll is held at most this long before answering empty.
	LongPollHold time.Duration

	// Invite code needed to create a panel account; empty closes registration.
	RegisterCode string
	WardenSecret string
	// How long a login stays valid.
	SessionTTL time.Duration

	// Donation text-to-speech. TTSProvider picks the service ("elevenlabs" or "fish"); the
	// panel only shows that one. An empty key for it turns TTS off.
	TTSProvider  string
	FishAPIKey   string
	FishModel    string
	ElevenAPIKey string
	ElevenModel  string
	// ElevenTags forces [expression] tags on for a model not known to understand them.
	ElevenTags bool
	// YtDlpPath is the yt-dlp program that finds requested songs on YouTube.
	YtDlpPath string
}

func Load() Config {
	loadDotEnv()
	c := Config{
		RobloxAPIKey:       os.Getenv("ROBLOX_API_KEY"),
		UniverseID:         os.Getenv("ROBLOX_UNIVERSE_ID"),
		BridgeKey:          os.Getenv("BRIDGE_KEY"),
		TikTokClientSecret: os.Getenv("TIKTOK_CLIENT_SECRET"),
		Host:               os.Getenv("HOST"),
		Port:               getenv("PORT", "8080"),
		AllowedOrigin:      os.Getenv("ALLOWED_ORIGIN"),
		DataDir:            getenv("DATA_DIR", "data"),
		PresenceTTL:        5 * time.Minute,
		GiftTTL:            48 * time.Hour,
		LongPollHold:       20 * time.Second,
		RegisterCode:       os.Getenv("REGISTER_CODE"),
		WardenSecret:       os.Getenv("STREAMER_PANEL_SECRET"),
		SessionTTL:         30 * 24 * time.Hour,
		FishAPIKey:         firstEnv("FISH_AUDIO_APIKEY", "FISH_API_KEY"),
		FishModel:          getenv("FISH_TTS_MODEL", "s2.1-pro"),
		ElevenAPIKey:       firstEnv("ELEVENLABS_API_KEY", "ELEVENLABS_APIKEY", "ELEVEN_API_KEY", "XI_API_KEY"),
		ElevenModel:        getenv("ELEVENLABS_MODEL", "eleven_v4_turbo"),
		ElevenTags:         os.Getenv("ELEVENLABS_TAGS") == "1",
		TTSProvider:        strings.ToLower(getenv("TTS_PROVIDER", "elevenlabs")),
		YtDlpPath:          getenv("YTDLP_PATH", "yt-dlp"),
	}
	if c.TTSProvider != "fish" {
		c.TTSProvider = "elevenlabs"
	}
	if c.BridgeKey == "" {
		panic("BRIDGE_KEY belum diisi di .env")
	}
	return c
}

func firstEnv(keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return ""
}

func getenv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func (c Config) MessagingEnabled() bool {
	return c.RobloxAPIKey != "" && c.UniverseID != ""
}

// loadDotEnv loads the first .env file found, walking up from the working directory.
// Real environment variables always win.
func loadDotEnv() {
	dir, err := os.Getwd()
	if err != nil {
		return
	}
	for range 4 {
		path := filepath.Join(dir, ".env")
		if f, err := os.Open(path); err == nil {
			scan := bufio.NewScanner(f)
			for scan.Scan() {
				line := strings.TrimSpace(scan.Text())
				if line == "" || strings.HasPrefix(line, "#") {
					continue
				}
				k, v, ok := strings.Cut(line, "=")
				if !ok {
					continue
				}
				k = strings.TrimSpace(k)
				v = strings.Trim(strings.TrimSpace(v), `"'`)
				if _, exists := os.LookupEnv(k); !exists {
					os.Setenv(k, v)
				}
			}
			f.Close()
			return
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return
		}
		dir = parent
	}
}

// Silence unused import if strconv is not needed elsewhere.
var _ = strconv.Itoa
