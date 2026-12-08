package store

import (
	"database/sql"
	"encoding/json"
	"time"
)

// Comment TTS settings are one validated JSON object per account (see httpapi/commenttts.go).

func (s *Store) migrateCommentTTS() error {
	_, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS comment_tts_settings (
			account_id INTEGER PRIMARY KEY,
			data       TEXT NOT NULL,
			updated_at INTEGER NOT NULL
		);
	`)
	return err
}

// CommentTTSSettings returns the saved settings, or nil when the account never saved any.
func (s *Store) CommentTTSSettings(accountID int64) (json.RawMessage, error) {
	var data string
	err := s.db.QueryRow(`SELECT data FROM comment_tts_settings WHERE account_id=?`, accountID).Scan(&data)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return json.RawMessage(data), nil
}

func (s *Store) SetCommentTTSSettings(accountID int64, data json.RawMessage) error {
	_, err := s.db.Exec(`INSERT INTO comment_tts_settings (account_id, data, updated_at) VALUES (?,?,?)
		ON CONFLICT(account_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`,
		accountID, string(data), time.Now().UnixMilli())
	return err
}
