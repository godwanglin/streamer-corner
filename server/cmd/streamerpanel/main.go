// Command streamerpanel serves the TikTok gift bridge and the streamer dashboard.
package main

import (
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"bloxvacuum-streamerpanel/internal/bridge"
	"bloxvacuum-streamerpanel/internal/config"
	"bloxvacuum-streamerpanel/internal/httpapi"
	"bloxvacuum-streamerpanel/internal/roblox"
	"bloxvacuum-streamerpanel/internal/store"
)

func main() {
	cfg := config.Load()
	if err := os.MkdirAll(cfg.DataDir, 0o755); err != nil {
		log.Fatal(err)
	}
	st, err := store.Open(filepath.Join(cfg.DataDir, "bridge.db"))
	if err != nil {
		log.Fatal(err)
	}
	defer st.Close()

	var publisher *roblox.Publisher
	if cfg.MessagingEnabled() {
		publisher = roblox.New(cfg.RobloxAPIKey, cfg.UniverseID)
		log.Printf("jalur utama: MessagingService (universe %s)", cfg.UniverseID)
	} else {
		log.Printf("ROBLOX_API_KEY atau ROBLOX_UNIVERSE_ID kosong, semua gift lewat long-polling")
	}
	br := bridge.New(st, publisher)

	mux := http.NewServeMux()
	api := httpapi.New(cfg, st, br)
	mux.Handle("/api/", api.Handler())
	if len(cfg.WardenSecret) >= 32 {
		internal := &http.Server{
			Addr: httpapi.WardenAddress, Handler: api.WardenHandler(),
			ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
			WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 1 << 14,
		}
		go func() {
			if err := internal.ListenAndServe(); err != nil {
				log.Fatalf("API internal Warden: %v", err)
			}
		}()
	} else {
		log.Print("API internal Warden nonaktif. Periksa STREAMER_PANEL_SECRET.")
	}
	mux.Handle("/", staticPanel())

	go housekeeping(cfg, st)

	addr := cfg.Host + ":" + cfg.Port
	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       15 * time.Second,
		// longer than the long-poll hold, so a held poll can still answer
		WriteTimeout:   cfg.LongPollHold + 15*time.Second,
		IdleTimeout:    60 * time.Second,
		MaxHeaderBytes: 1 << 16,
	}
	log.Printf("panel siap di http://localhost%s", addr)
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}

// housekeeping drops silent servers every minute and old gifts every hour, so neither
// table grows without bound when nobody opens the dashboard.
func housekeeping(cfg config.Config, st *store.Store) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	lastGiftPrune := time.Time{}
	for range tick.C {
		if err := st.PrunePresence(cfg.PresenceTTL); err != nil {
			log.Printf("prune presence: %v", err)
		}
		if err := st.PruneSessions(); err != nil {
			log.Printf("prune sessions: %v", err)
		}
		if time.Since(lastGiftPrune) >= time.Hour {
			lastGiftPrune = time.Now()
			if n, err := st.PruneGifts(time.Now().Add(-cfg.GiftTTL)); err != nil {
				log.Printf("prune gifts: %v", err)
			} else if n > 0 {
				log.Printf("hapus %d gift lama (> %s)", n, cfg.GiftTTL)
			}
		}
	}
}

// staticPanel serves the built React dashboard when it exists, so one process
// serves both the API and the panel. Unknown paths (/login, /streamers/settings, ...)
// get index.html so the browser-side router can show the right page.
func staticPanel() http.Handler {
	dir := filepath.Join("..", "web", "dist")
	if _, err := os.Stat(dir); err != nil {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "panel belum di-build (jalankan npm run build di folder web)", http.StatusNotFound)
		})
	}
	files := http.FileServer(http.Dir(dir))
	index := filepath.Join(dir, "index.html")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if path != "/" {
			if info, err := os.Stat(filepath.Join(dir, filepath.FromSlash(filepath.Clean("/"+path)))); err == nil && !info.IsDir() {
				switch {
				case strings.HasPrefix(path, "/assets/"):
					// file names carry a content hash, so they never change
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				case strings.HasPrefix(path, "/tiktok-gifts/"):
					w.Header().Set("Cache-Control", "public, max-age=86400")
				}
				files.ServeHTTP(w, r)
				return
			}
			if strings.HasPrefix(path, "/assets/") || strings.HasPrefix(path, "/tiktok-gifts/") || strings.HasPrefix(path, "/api/") {
				http.NotFound(w, r)
				return
			}
		}
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, index)
	})
}
