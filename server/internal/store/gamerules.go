package store

import (
	"database/sql"
	"strings"
)

// Gift rules of games other than Blox Vacuum, kept apart per game so switching games in the
// panel never touches another game's rules. Blox Vacuum keeps its own "interactions" table.

func (s *Store) GameInteractions(accountID int64, gameID string) ([]Interaction, error) {
	rows, err := s.db.Query(`SELECT gift_id, gift_name, action, value, power FROM game_interactions
		WHERE account_id=? AND game_id=? ORDER BY gift_name`, accountID, gameID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Interaction{}
	for rows.Next() {
		var it Interaction
		if err := rows.Scan(&it.GiftID, &it.GiftName, &it.Action, &it.Value, &it.Power); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// ReplaceGameInteractions swaps one game's whole rule list for a streamer.
func (s *Store) ReplaceGameInteractions(accountID int64, gameID string, list []Interaction) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM game_interactions WHERE account_id=? AND game_id=?`, accountID, gameID); err != nil {
		return err
	}
	for _, it := range list {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO game_interactions (account_id, game_id, gift_id, gift_name, name_key, action, value, power)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			accountID, gameID, it.GiftID, it.GiftName, strings.ToLower(it.GiftName), it.Action, it.Value, it.Power); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// GameRuleFor is RuleFor for a game other than Blox Vacuum.
func (s *Store) GameRuleFor(accountID int64, gameID string, giftID int64, giftName string) (Interaction, bool, error) {
	var it Interaction
	var err error
	q := `SELECT gift_id, gift_name, action, value, power FROM game_interactions WHERE account_id=? AND game_id=? AND `
	if giftID != 0 {
		err = s.db.QueryRow(q+`gift_id=?`, accountID, gameID, giftID).Scan(&it.GiftID, &it.GiftName, &it.Action, &it.Value, &it.Power)
	} else {
		err = s.db.QueryRow(q+`name_key=? LIMIT 1`, accountID, gameID, strings.ToLower(giftName)).Scan(&it.GiftID, &it.GiftName, &it.Action, &it.Value, &it.Power)
	}
	if err == sql.ErrNoRows {
		return Interaction{}, false, nil
	}
	return it, err == nil, err
}
