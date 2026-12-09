package store

import (
	"database/sql"
	"encoding/json"
	"time"
)

// Song request settings are one validated JSON object per account (see httpapi/music.go).
// The queue itself lives in memory: it only matters while the streamer is live.

func (s *Store) migrateMusic() error {
	_, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS music_settings (
			account_id INTEGER PRIMARY KEY,
			data       TEXT NOT NULL,
			updated_at INTEGER NOT NULL
		);
	`)
	return err
}

// MusicSettings returns the saved settings, or nil when the account never saved any.
func (s *Store) MusicSettings(accountID int64) (json.RawMessage, error) {
	var data string
	err := s.db.QueryRow(`SELECT data FROM music_settings WHERE account_id=?`, accountID).Scan(&data)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return json.RawMessage(data), nil
}

func (s *Store) SetMusicSettings(accountID int64, data json.RawMessage) error {
	_, err := s.db.Exec(`INSERT INTO music_settings (account_id, data, updated_at) VALUES (?,?,?)
		ON CONFLICT(account_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`,
		accountID, string(data), time.Now().UnixMilli())
	return err
}
