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
		-- other games: one list per account and game (Blox Vacuum keeps live_triggers)
		CREATE TABLE IF NOT EXISTS game_live_triggers (
			account_id INTEGER NOT NULL,
			game_id    TEXT NOT NULL,
			data       TEXT NOT NULL,
			updated_at INTEGER NOT NULL,
			PRIMARY KEY (account_id, game_id)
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

// GameLiveTriggers is LiveTriggers for a game other than Blox Vacuum.
func (s *Store) GameLiveTriggers(accountID int64, gameID string) (json.RawMessage, error) {
	if gameOr(gameID) == DefaultGame {
		return s.LiveTriggers(accountID)
	}
	var data string
	err := s.db.QueryRow(`SELECT data FROM game_live_triggers WHERE account_id=? AND game_id=?`, accountID, gameID).Scan(&data)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return json.RawMessage(data), nil
}

func (s *Store) SetGameLiveTriggers(accountID int64, gameID string, data json.RawMessage) error {
	if gameOr(gameID) == DefaultGame {
		return s.SetLiveTriggers(accountID, data)
	}
	_, err := s.db.Exec(`INSERT INTO game_live_triggers (account_id, game_id, data, updated_at) VALUES (?,?,?,?)
		ON CONFLICT(account_id, game_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`,
		accountID, gameID, string(data), time.Now().UnixMilli())
	return err
}
