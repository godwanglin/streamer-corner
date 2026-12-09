package store

import (
	"database/sql"
	"encoding/json"
	"time"
)

// Live triggers (follow, share, taps, ...) are one validated JSON list per account (see
// httpapi/livetriggers.go), like the song request settings.

func (s *Store) migrateLiveTriggers() error {
	_, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS live_triggers (
			account_id INTEGER PRIMARY KEY,
			data       TEXT NOT NULL,
			updated_at INTEGER NOT NULL
		);
	`)
	return err
}

// LiveTriggers returns the saved list, or nil when the account never saved one.
func (s *Store) LiveTriggers(accountID int64) (json.RawMessage, error) {
	var data string
	err := s.db.QueryRow(`SELECT data FROM live_triggers WHERE account_id=?`, accountID).Scan(&data)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return json.RawMessage(data), nil
}

func (s *Store) SetLiveTriggers(accountID int64, data json.RawMessage) error {
	_, err := s.db.Exec(`INSERT INTO live_triggers (account_id, data, updated_at) VALUES (?,?,?)
		ON CONFLICT(account_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`,
		accountID, string(data), time.Now().UnixMilli())
	return err
}
