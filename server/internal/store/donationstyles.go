package store

import (
	"database/sql"
	"encoding/json"
	"time"
)

// Donation styles are the looks a streamer made for the Donasi widget: card, colours, fonts
// and sizes, separately for a plain donation and one with a media share. They are kept as
// one validated JSON array per account (see httpapi/donationstyles.go).

func (s *Store) migrateDonationStyles() error {
	_, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS donation_styles (
			account_id INTEGER PRIMARY KEY,
			items      TEXT NOT NULL DEFAULT '[]',
			updated_at INTEGER NOT NULL
		);
	`)
	if err != nil {
		return err
	}
	return s.migrateTTS()
}

// DonationStyles returns the account's styles, "[]" when it has none yet.
func (s *Store) DonationStyles(accountID int64) (json.RawMessage, error) {
	var items string
	err := s.db.QueryRow(`SELECT items FROM donation_styles WHERE account_id=?`, accountID).Scan(&items)
	if err == sql.ErrNoRows {
		return json.RawMessage("[]"), nil
	}
	if err != nil {
		return nil, err
	}
	return json.RawMessage(items), nil
}

func (s *Store) SetDonationStyles(accountID int64, items json.RawMessage) error {
	_, err := s.db.Exec(`INSERT INTO donation_styles (account_id, items, updated_at) VALUES (?,?,?)
		ON CONFLICT(account_id) DO UPDATE SET items=excluded.items, updated_at=excluded.updated_at`,
		accountID, string(items), time.Now().UnixMilli())
	return err
}
