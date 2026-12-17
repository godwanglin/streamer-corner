package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"strings"
	"time"
)

// Account is a panel login. The first account ever created is the admin; every
// later one is a streamer who only sees their own settings.
type Account struct {
	ID        int64
	Username  string
	Role      string // "admin" or "streamer"
	CreatedAt time.Time
}

// Interaction maps one TikTok gift to one game action (a Config.Gifts Id in Roblox).
type Interaction struct {
	GiftID   int64  `json:"giftId"`
	GiftName string `json:"giftName"`
	Action   string `json:"action"`
	Value    int    `json:"value"` // the action's amount (dirt, seconds); 0 = game default. Column: kotoran
	// Power is the kick strength for games that have one; 0 = the game's own. Saved for games
	// other than Blox Vacuum (game_interactions), which has no action with a power.
	Power float64 `json:"power,omitempty"`
}

var (
	ErrTaken    = errors.New("sudah dipakai")
	ErrNotFound = errors.New("tidak ditemukan")
)

func (s *Store) migrateAccounts() error {
	_, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS accounts (
			id            INTEGER PRIMARY KEY AUTOINCREMENT,
			username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
			password_hash TEXT NOT NULL,
			role          TEXT NOT NULL,
			created_at    INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS sessions (
			token_hash TEXT PRIMARY KEY,
			account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
			expires_at INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account_id);
		CREATE TABLE IF NOT EXISTS interactions (
			account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
			gift_id    INTEGER NOT NULL,
			gift_name  TEXT NOT NULL,
			name_key   TEXT NOT NULL,
			action     TEXT NOT NULL,
			PRIMARY KEY (account_id, gift_id)
		);
		CREATE INDEX IF NOT EXISTS interactions_name ON interactions(account_id, name_key);
	`)
	if err != nil {
		return err
	}
	if err := s.addColumn("links", "account_id", "INTEGER"); err != nil {
		return err
	}
	if err := s.addColumn("gifts", "action", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.addColumn("interactions", "kotoran", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := s.addColumn("gifts", "kotoran", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	// Mawar / Big were merged into one "Kotoran" action whose amount the streamer sets.
	if _, err := s.db.Exec(`
		UPDATE interactions SET kotoran = CASE WHEN action='Big' AND kotoran=0 THEN 50000 ELSE kotoran END,
			action='Kotoran'
		WHERE action IN ('Mawar','Big')`); err != nil {
		return err
	}
	_, err = s.db.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS links_account ON links(account_id) WHERE account_id IS NOT NULL`)
	if err != nil {
		return err
	}
	if err := s.addColumn("links", "saweria_key", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.addColumn("links", "sociabuzz_token", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.addColumn("links", "sociabuzz_channel", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.migrateWarden(); err != nil {
		return err
	}
	return s.migrateOverlays()
}

func isUniqueErr(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

// CreateAccount adds a login. The very first account becomes the admin.
func (s *Store) CreateAccount(username, passwordHash string) (Account, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return Account{}, err
	}
	defer tx.Rollback()
	var n int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM accounts`).Scan(&n); err != nil {
		return Account{}, err
	}
	role := "streamer"
	if n == 0 {
		role = "admin"
	}
	now := time.Now()
	res, err := tx.Exec(`INSERT INTO accounts (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)`,
		username, passwordHash, role, now.UnixMilli())
	if isUniqueErr(err) {
		return Account{}, ErrTaken
	}
	if err != nil {
		return Account{}, err
	}
	id, _ := res.LastInsertId()
	if err := tx.Commit(); err != nil {
		return Account{}, err
	}
	return Account{ID: id, Username: username, Role: role, CreatedAt: now}, nil
}

// AccountForLogin returns the account and its password hash.
func (s *Store) AccountForLogin(username string) (Account, string, error) {
	var a Account
	var hash string
	var created int64
	err := s.db.QueryRow(`SELECT id, username, role, created_at, password_hash FROM accounts WHERE username=? AND id NOT IN (SELECT account_id FROM warden_accounts EXCEPT SELECT account_id FROM warden_legacy)`, username).
		Scan(&a.ID, &a.Username, &a.Role, &created, &hash)
	if err == sql.ErrNoRows {
		return a, "", ErrNotFound
	}
	a.CreatedAt = time.UnixMilli(created)
	return a, hash, err
}

func (s *Store) CreateSession(tokenHash string, accountID int64, expires time.Time) error {
	_, err := s.db.Exec(`INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)`,
		tokenHash, accountID, expires.UnixMilli())
	return err
}

// SessionAccount resolves a live session to its account.
func (s *Store) SessionAccount(tokenHash string) (Account, error) {
	var a Account
	var created int64
	err := s.db.QueryRow(`
		SELECT a.id, a.username, a.role, a.created_at
		FROM sessions s JOIN accounts a ON a.id = s.account_id
		LEFT JOIN warden_accounts w ON w.account_id=a.id
 WHERE s.token_hash=? AND s.expires_at>? AND (w.account_id IS NULL OR (a.id IN (SELECT account_id FROM warden_legacy) AND s.token_hash NOT IN (SELECT token_hash FROM warden_sessions)) OR (w.valid_until>? AND (a.role='streamer' OR a.id IN (SELECT account_id FROM warden_verified_owner))))`, tokenHash, time.Now().UnixMilli(), time.Now().Unix()).
		Scan(&a.ID, &a.Username, &a.Role, &created)
	if err == sql.ErrNoRows {
		return a, ErrNotFound
	}
	a.CreatedAt = time.UnixMilli(created)
	return a, err
}

func (s *Store) DeleteSession(tokenHash string) error {
	_, err := s.db.Exec(`DELETE FROM sessions WHERE token_hash=?`, tokenHash)
	return err
}

// PruneSessions removes expired logins.
func (s *Store) PruneSessions() error {
	_, err := s.db.Exec(`DELETE FROM sessions WHERE expires_at<=?`, time.Now().UnixMilli())
	return err
}

// LinkForAccount returns the Roblox/TikTok pair a streamer saved.
func (s *Store) LinkForAccount(accountID int64) (Link, bool, error) {
	var l Link
	var upd int64
	err := s.db.QueryRow(`SELECT user_id, username, tiktok_username, updated_at FROM links WHERE account_id=?`, accountID).
		Scan(&l.UserID, &l.Username, &l.TikTokUsername, &upd)
	if err == sql.ErrNoRows {
		return l, false, nil
	}
	l.AccountID = accountID
	l.UpdatedAt = time.UnixMilli(upd)
	return l, err == nil, err
}

// SaveAccountLink replaces a streamer's Roblox/TikTok pair. A Roblox account or a TikTok
// account that another streamer already claimed is refused with ErrTaken.
func (s *Store) SaveAccountLink(accountID int64, l Link) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := checkManagedLink(tx, accountID, l); err != nil {
		return err
	}
	var owner sql.NullInt64
	err = tx.QueryRow(`SELECT account_id FROM links WHERE user_id=?`, l.UserID).Scan(&owner)
	if err == nil && owner.Valid && owner.Int64 != accountID {
		return ErrTaken
	}
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	// Read the secrets first: the DELETE below removes the only row that holds them, so a
	// lookup after it always comes back empty and the next page load mints a new token.
	// The Sociabuzz channel lives in the same row, so it is carried over too (it used to be
	// dropped here, which emptied the channel on every Simpan).
	var saweriaKey, sociabuzzToken, sociabuzzChannel string
	err = tx.QueryRow(`SELECT COALESCE(saweria_key,''), COALESCE(sociabuzz_token,''), COALESCE(sociabuzz_channel,'') FROM links WHERE account_id=?`, accountID).
		Scan(&saweriaKey, &sociabuzzToken, &sociabuzzChannel)
	if err == sql.ErrNoRows {
		err = nil
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM links WHERE account_id=? OR user_id=?`, accountID, l.UserID); err != nil {
		return err
	}
	_, err = tx.Exec(`INSERT INTO links (user_id, username, tiktok_username, updated_at, account_id, saweria_key, sociabuzz_token, sociabuzz_channel)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		l.UserID, l.Username, l.TikTokUsername, time.Now().UnixMilli(), accountID, saweriaKey, sociabuzzToken, sociabuzzChannel)
	if isUniqueErr(err) {
		return ErrTaken
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

// SetSaweriaKey stores the stream key Saweria signs its donation callbacks with.
// An empty key turns the integration off. false = the account has no link row yet.
func (s *Store) SetSaweriaKey(accountID int64, key string) (bool, error) {
	res, err := s.db.Exec(`UPDATE links SET saweria_key=? WHERE account_id=?`, key, accountID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// SaweriaKey is the stream key saved for an account (empty = not set).
func (s *Store) SaweriaKey(accountID int64) (string, error) {
	var key string
	err := s.db.QueryRow(`SELECT COALESCE(saweria_key,'') FROM links WHERE account_id=?`, accountID).Scan(&key)
	if err == sql.ErrNoRows {
		return "", nil
	}
	return key, err
}

// SaweriaAccounts lists every account that turned Saweria on, as (account id, stream key).
func (s *Store) SaweriaAccounts() (map[int64]string, error) {
	rows, err := s.db.Query(`SELECT account_id, saweria_key FROM links WHERE account_id IS NOT NULL AND saweria_key<>''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var id int64
		var key string
		if err := rows.Scan(&id, &key); err != nil {
			return nil, err
		}
		out[id] = key
	}
	return out, rows.Err()
}

// AccountBySociabuzzToken finds the account a webhook token belongs to (0 = none).
func (s *Store) AccountBySociabuzzToken(token string) (int64, error) {
	var id int64
	err := s.db.QueryRow(`SELECT account_id FROM links WHERE sociabuzz_token=?`, token).Scan(&id)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	return id, err
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// EnsureSociabuzzToken returns the account's secret webhook token, creating one the first
// time. ok is false when the account has no link row yet.
func (s *Store) EnsureSociabuzzToken(accountID int64) (token string, ok bool, err error) {
	err = s.db.QueryRow(`SELECT COALESCE(sociabuzz_token,'') FROM links WHERE account_id=?`, accountID).Scan(&token)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil || token != "" {
		return token, err == nil, err
	}
	token = randomHex(16)
	res, err := s.db.Exec(`UPDATE links SET sociabuzz_token=? WHERE account_id=? AND sociabuzz_token=''`, token, accountID)
	if err != nil {
		return "", false, err
	}
	if n, _ := res.RowsAffected(); n == 0 { // another request created it first
		err = s.db.QueryRow(`SELECT sociabuzz_token FROM links WHERE account_id=?`, accountID).Scan(&token)
	}
	return token, err == nil, err
}

// SetSociabuzzChannel remembers the Ably channel id a streamer's media shares arrive on.
func (s *Store) SetSociabuzzChannel(accountID int64, channel string) error {
	_, err := s.db.Exec(`UPDATE links SET sociabuzz_channel=? WHERE account_id=?`, channel, accountID)
	return err
}

// SociabuzzChannels lists every account that has one, as (account id, channel id).
func (s *Store) SociabuzzChannels() (map[int64]string, error) {
	rows, err := s.db.Query(`SELECT account_id, sociabuzz_channel FROM links WHERE account_id IS NOT NULL AND sociabuzz_channel<>''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var id int64
		var channel string
		if err := rows.Scan(&id, &channel); err != nil {
			return nil, err
		}
		out[id] = channel
	}
	return out, rows.Err()
}

func (s *Store) Interactions(accountID int64) ([]Interaction, error) {
	rows, err := s.db.Query(`SELECT gift_id, gift_name, action, COALESCE(kotoran,0) FROM interactions WHERE account_id=? ORDER BY gift_name`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Interaction{}
	for rows.Next() {
		var it Interaction
		if err := rows.Scan(&it.GiftID, &it.GiftName, &it.Action, &it.Value); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// ReplaceInteractions swaps a streamer's whole gift -> action table in one transaction.
func (s *Store) ReplaceInteractions(accountID int64, list []Interaction) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM interactions WHERE account_id=?`, accountID); err != nil {
		return err
	}
	for _, it := range list {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO interactions (account_id, gift_id, gift_name, name_key, action, kotoran) VALUES (?, ?, ?, ?, ?, ?)`,
			accountID, it.GiftID, it.GiftName, strings.ToLower(it.GiftName), it.Action, it.Value); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// RuleFor picks the streamer's rule for a gift, by TikTok gift id when known,
// otherwise by gift name. ok is false when the gift is not mapped.
func (s *Store) RuleFor(accountID, giftID int64, giftName string) (Interaction, bool, error) {
	var it Interaction
	var err error
	if giftID != 0 {
		err = s.db.QueryRow(`SELECT gift_id, gift_name, action, COALESCE(kotoran,0) FROM interactions WHERE account_id=? AND gift_id=?`,
			accountID, giftID).Scan(&it.GiftID, &it.GiftName, &it.Action, &it.Value)
	} else {
		err = s.db.QueryRow(`SELECT gift_id, gift_name, action, COALESCE(kotoran,0) FROM interactions WHERE account_id=? AND name_key=? LIMIT 1`,
			accountID, strings.ToLower(giftName)).Scan(&it.GiftID, &it.GiftName, &it.Action, &it.Value)
	}
	if err == sql.ErrNoRows {
		return Interaction{}, false, nil
	}
	return it, err == nil, err
}
