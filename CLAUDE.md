# StreamerPanel — konteks untuk agent

Panel streamer untuk game Roblox: gift TikTok LIVE dan donasi (Saweria / Sociabuzz) memicu aksi di dalam game, plus overlay OBS, TTS donasi, baca komentar, dan request musik. Awalnya dibuat khusus untuk game **Blox Vacuum**. Folder ini dipindah dari `C:\dev\RobloxWorks\BloxVacuum\StreamerPanel` ke `C:\dev\RobloxWorks\StreamerPanel` (2026-12-15) supaya bisa dipakai **game lain juga**.

## Cara kerja dengan user
- User menulis dalam bahasa Indonesia santai dan memanggil "lek". Jawab dalam bahasa Indonesia yang ringkas dan jelas.
- **Commit, push, dan deploy hanya kalau user minta.** Perubahan di Roblox Studio juga gak di-publish tanpa izin.
- Perubahan frontend selesai dengan `npm run build` di `web`, lalu ingatkan user untuk Ctrl+F5.
- Tanya dulu sebelum perubahan berisiko (hapus data, migrasi DB, ubah VPS).
- Visual harus orisinal. Jangan meniru game atau brand lain.

## Aturan keamanan (wajib)
- `.env` berisi rahasia: `ROBLOX_API_KEY`, `BRIDGE_KEY`, `TIKTOK_CLIENT_SECRET`, `REGISTER_CODE`, `EULER_API_KEY`, `ELEVENLABS_APIKEY`, `FISH_AUDIO_APIKEY`. **Jangan pernah dicetak, di-log, atau ditampilkan.** Kalau perlu, laporkan cuma ada/tidak, panjangnya, dan status code.
- Jangan commit `.env`, `server/data/` (`bridge.db`, `webhooks.log`, `tts/`), file `.exe`, atau binary deploy.
- `webhooks.log` berisi nama, pesan, dan email donatur. Selalu disensor kalau ditampilkan.
- Token overlay, token webhook Sociabuzz per akun, dan stream key Saweria juga rahasia. Yang boleh ditampilkan cuma panjangnya. Di UI, key Saweria ditampilkan tersamar (4 karakter awal + 4 akhir).
- Jangan cetak nama atau komentar penonton TikTok. Log server hanya memuat "live akun N" dan 6 digit terakhir room id.
- Username TikTok **tidak boleh muncul di dalam game Roblox**, karena user menganggapnya sensitif menurut aturan Roblox.
- Jangan ganti device id atau ttwid untuk menghindari `DEVICE_BLOCKED` TikTok, dan jangan pasang proxy untuk menghindari blokir. Yang dipakai cuma cooldown, backoff, dan jalur Euler.
- Jangan pernah memegang password panel milik user. Tes pakai instance atau akun sementara.
- Kalau menjalankan server lokal, filter output-nya dengan `grep -v -i -E "token|key|secret|@"`.

## Struktur
- `server/`: Go (module `bloxvacuum-streamerpanel`), port 8080, SQLite di `server/data/bridge.db`.
  - `cmd/streamerpanel`: main.
  - `internal/config`: env dan `.env` (dicari naik dari folder kerja).
  - `internal/roblox/messaging.go`: Open Cloud MessagingService (topic `BloxGift`) dan antrean MemoryStore `BloxGiftQueue`.
  - `internal/bridge`: kirim gift ke game. Rute utama MessagingService, lalu long-poll, lalu MemoryStore. Gift di-batch 0,8 detik, maksimal 5 per request.
  - `internal/httpapi`: semua endpoint.
    - Game memanggil `/api/game/presence|poll|ack|state` dengan header `X-Bridge-Key`.
    - Panel memakai `/api/streamer/*`, admin memakai `/api/admin/*`.
    - Overlay publik ada di `/overlay/<token>`.
  - `internal/store`: tabel SQLite (akun, link Roblox/TikTok, interaksi gift ke aksi, overlay, TTS, musik, live_log, dan lainnya).
  - `internal/overlay`: hub long-poll untuk overlay.
- `web/`: React + Vite.
  - Komponen bersama: `SettingsKit`, `Button`, `Toast`, `MiniPlayer`.
  - Tema ada di `theme.js`. Tema "blox" adalah gaya Blox Vacuum.
- `livebridge/`: Node (`tiktok-live-connector` 2.5.0). Proses ini dijalankan server Go dan berkomunikasi lewat stdin/stdout JSON per baris, untuk membaca TikTok LIVE (gift, komentar, like, follow, share, penonton).

## Bagian yang masih khusus Blox Vacuum (target pekerjaan "multi-game")
- **Satu game per server:** `ROBLOX_UNIVERSE_ID` dan `ROBLOX_API_KEY` diatur global di `.env`. Universe Blox Vacuum = 10782139455.
- **Daftar aksi game di-hardcode** di `server/internal/httpapi/accounts.go` (`gameActions`: Kotoran, Helper, Boost2/3, WinAdd/WinRemove, Jail/Unjail, Flood, ResetDirt). Komentarnya: "Keep in sync with ReplicatedStorage.BloxVacuum.Config.Gifts". Parameter aksi tersimpan di kolom DB bernama `kotoran`, warisan nama lama.
- **Status game:** `/api/game/state` mengirim `wins`, `target`, dan `jailEnds`, yang dipakai widget overlay "Panel WIN" dan "Timer kurungan". Keduanya khusus Blox Vacuum.
- **Nama dan branding:** "Blox Vacuum" muncul di `web/index.html`, `Layout.jsx`, `Login.jsx`, dan `theme.js`.
- **Topic dan antrean Roblox** (`BloxGift`, `BloxGiftQueue`) memakai nama tetap.
- **Akun:** tiap akun panel menautkan satu nama Roblox dan satu nama TikTok. Belum ada konsep "game mana".
- **Sisi game:** di place Blox Vacuum (bukan di repo ini) ada `ServerScriptService.GiftBridge` (presence heartbeat, MessagingService, long-poll, antrean MemoryStore, dedup, ack). Gift diteruskan ke `ServerStorage.RunGift`, lalu ke `DirtService`. Game lain butuh script bridge setara. Idealnya script itu dijadikan modul generik yang bisa dipasang di game mana pun.

## Status saat ini (2026-12-15)
- Branch `panel-music-triggers-theme`, commit terakhir `68e7b1c`, belum di-merge ke `main`. Remote `origin` = GitHub `godwanglin/streamer-corner`.
- **Belum di-commit:** jalur Euler Stream WebSocket di `livebridge/euler.mjs` dan `livebridge/index.mjs`. User minta **jangan commit dulu**.
  - Aktif lewat `LIVEBRIDGE_MODE=euler`. Euler yang menyambung ke TikTok, jadi IP VPS gak terlihat. Key yang dipakai adalah `LIVEBRIDGE_SIGN_KEY`, yang diisi server dari `EULER_API_KEY`.
  - Fallback otomatis ke jalur langsung selama 30 menit setelah 3 kali gagal tersambung atau saat Euler menolak. Perpindahannya dicatat di `/admin/live-logs`.
  - Sudah dites di lokal pada live sungguhan: komentar, gift, like, penonton masuk, jumlah penonton (`viewerCount`), dan share terbaca dengan benar. Follow dikenali dari `displayType` `pm_main_follow…` atau `action` = 1. Fallback juga sudah dites.
  - Paket Euler gratis: 1.500 request per hari, 25 WebSocket bersamaan. Tiap kali menyambung lewat Euler memakai 1 request, jadi cek ringan `api-live` dijalankan dulu.
- **Produksi:** https://streamer.devnuby.id, di VPS alias `aidev` (`ssh -F ~/.ssh_tmp/config aidev`), folder `/www/wwwroot/streamer.devnuby.id`, systemd unit `streamerpanel`, `.env` VPS dengan chmod 600.
  - Deploy:
    1. Cross-build: `cd server && GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -o ../deploy-streamerpanel ./cmd/streamerpanel`.
    2. Tar binary, `web/dist`, `server/internal`, `server/cmd`, `web/src`, dan `livebridge/*.mjs`.
    3. `scp` ke `/tmp` di VPS.
    4. Backup binary lama ke `/tmp/streamerpanel.prev`, tukar file, lalu `systemctl restart streamerpanel`.
  - Produksi belum memakai mode Euler.
- Sisa folder lama `C:\dev\RobloxWorks\BloxVacuum\StreamerPanel` masih ada dan sudah gak dipakai. Isinya database lama dan `webhooks.log`. Hapus hanya kalau user setuju.

## Menjalankan lokal
- Server (dari `server/`):
  ```
  go build -o streamerpanel.exe ./cmd/streamerpanel
  ./streamerpanel.exe 2>&1 | grep -v -i -E "token|key|secret|@"
  ```
  Tambahkan `LIVEBRIDGE_MODE=euler` di depan perintah kalau ingin memakai jalur Euler.
- Tes Go: `cd server && go test ./...`.
- Web: `cd web && npm run build`. Hasilnya dilayani server Go di http://localhost:8080.
