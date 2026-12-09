package store

import (
	"database/sql"
	"encoding/json"
	"time"
)

// TTS settings are one validated JSON object per account (see httpapi/tts.go).

func (s *Store) migrateTTS() error {
	_, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS tts_settings (
			account_id INTEGER PRIMARY KEY,
			data       TEXT NOT NULL,
			updated_at INTEGER NOT NULL
		);
	`)
	if err != nil {
		return err
	}
	if err := s.migrateCommentTTS(); err != nil {
		return err
	}
	if err := s.migrateMusic(); err != nil {
		return err
	}
	if err := s.migrateLiveTriggers(); err != nil {
		return err
	}
	return s.migrateLiveLog()
}

// TTSSettings returns the saved settings, or nil when the account never saved any.
func (s *Store) TTSSettings(accountID int64) (json.RawMessage, error) {
	var data string
	err := s.db.QueryRow(`SELECT data FROM tts_settings WHERE account_id=?`, accountID).Scan(&data)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return json.RawMessage(data), nil
}

func (s *Store) SetTTSSettings(accountID int64, data json.RawMessage) error {
	_, err := s.db.Exec(`INSERT INTO tts_settings (account_id, data, updated_at) VALUES (?,?,?)
		ON CONFLICT(account_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`,
		accountID, string(data), time.Now().UnixMilli())
	return err
}
