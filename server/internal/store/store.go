// Package store persists the bridge state in an embedded SQLite database.
package store

import (
	"database/sql"
	"fmt"
	"os"
	"time"

	_ "modernc.org/sqlite"
)

type Store struct {
	db *sql.DB
}

type Gift struct {
	TrxID       string
	UserID      int64
	Username    string // Roblox account the gift is for (the streamer)
	Sender      string // TikTok viewer who sent it, shown in game
	GiftName    string
	Action      string // game action chosen on the web (Config.Gifts Id); empty = game default
	Value       int    // amount chosen by the streamer (dirt / seconds); 0 = game default. Column: kotoran
	Coins       int
	Amount      int
	GameID      string  // game the gift is for; Blox Vacuum = "bloxvacuum"
	Power       float64 // kick strength for games that have one; 0 = the game's own
	Session     string  // presence session of the game server it was queued for (other games)
	JobID       string
	Route       string
	Status      string
	ReceivedAt  time.Time
	DeliveredAt *time.Time
	AckedAt     *time.Time
}

type ServerPresence struct {
	GameID    string // "bloxvacuum" for the original bridge
	Session   string // per-login id from game bridges that send one
	JobID     string
	UserID    int64
	Username  string
	UpdatedAt time.Time
}

type Link struct {
	AccountID      int64 // panel account that owns this link; 0 for links the admin made
	UserID         int64
	Username       string
	TikTokUsername string
	UpdatedAt      time.Time
}

func Open(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{db: db}
	if err := s.backupBeforeMultiGame(path); err != nil {
		db.Close()
		return nil, err
	}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

// backupBeforeMultiGame copies the database once, before the multi-game columns are added,
// to <path>.bak-premultigame. A fresh database, or one already migrated, is not copied.
func (s *Store) backupBeforeMultiGame(path string) error {
	var gifts int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='gifts'`).Scan(&gifts); err != nil || gifts == 0 {
		return err
	}
	var done int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('gifts') WHERE name='game_id'`).Scan(&done); err != nil || done > 0 {
		return err
	}
	backup := path + ".bak-premultigame"
	if _, err := os.Stat(backup); err == nil {
		return nil
	}
	if _, err := s.db.Exec(`VACUUM INTO ?`, backup); err != nil {
		return fmt.Errorf("backup sebelum migrasi multi-game: %w", err)
	}
	return nil
}

func (s *Store) migrate() error {
	_, err := s.db.Exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA busy_timeout = 5000;
		CREATE TABLE IF NOT EXISTS gifts (
			trx_id       TEXT PRIMARY KEY,
			user_id      INTEGER NOT NULL DEFAULT 0,
			username     TEXT NOT NULL DEFAULT '',
			gift_name    TEXT NOT NULL,
			coins        INTEGER NOT NULL DEFAULT 0,
			amount       INTEGER NOT NULL DEFAULT 1,
			job_id       TEXT NOT NULL DEFAULT '',
			route        TEXT NOT NULL DEFAULT '',
			status       TEXT NOT NULL DEFAULT 'queued',
			received_at  INTEGER NOT NULL,
			delivered_at INTEGER,
			acked_at     INTEGER
		);
		CREATE INDEX IF NOT EXISTS gifts_status ON gifts(status, received_at);
		CREATE INDEX IF NOT EXISTS gifts_job ON gifts(job_id, received_at);
		CREATE INDEX IF NOT EXISTS gifts_recv ON gifts(received_at);
		-- one row per player: a server with 4 players reports 4 rows, and a player who
		-- moves to another server overwrites their old row.
		DROP TABLE IF EXISTS presence;
		CREATE TABLE IF NOT EXISTS presence_v2 (
			user_id    INTEGER PRIMARY KEY,
			job_id     TEXT NOT NULL,
			username   TEXT NOT NULL,
			updated_at INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS presence_v2_job ON presence_v2(job_id);
		CREATE TABLE IF NOT EXISTS links (
			user_id          INTEGER PRIMARY KEY,
			username         TEXT NOT NULL,
			tiktok_username  TEXT NOT NULL UNIQUE,
			updated_at       INTEGER NOT NULL
		);
	`)
	if err != nil {
		return err
	}
	if err := s.addColumn("gifts", "sender", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	// multi-game: every old row belongs to Blox Vacuum
	for _, c := range [][3]string{
		{"gifts", "game_id", "TEXT NOT NULL DEFAULT 'bloxvacuum'"},
		{"gifts", "power", "REAL NOT NULL DEFAULT 0"},
		{"gifts", "session", "TEXT NOT NULL DEFAULT ''"},
		{"presence_v2", "game_id", "TEXT NOT NULL DEFAULT 'bloxvacuum'"},
		{"presence_v2", "session", "TEXT NOT NULL DEFAULT ''"},
	} {
		if err := s.addColumn(c[0], c[1], c[2]); err != nil {
			return err
		}
	}
	if _, err := s.db.Exec(`
		CREATE INDEX IF NOT EXISTS gifts_game_job ON gifts(game_id, job_id, received_at);
		-- gift rules of games other than Blox Vacuum (whose rules stay in "interactions")
		CREATE TABLE IF NOT EXISTS game_interactions (
			account_id INTEGER NOT NULL,
			game_id    TEXT NOT NULL,
			gift_id    INTEGER NOT NULL,
			gift_name  TEXT NOT NULL,
			name_key   TEXT NOT NULL,
			action     TEXT NOT NULL,
			value      INTEGER NOT NULL DEFAULT 0,
			power      REAL NOT NULL DEFAULT 0,
			PRIMARY KEY (account_id, game_id, gift_id)
		);
		CREATE INDEX IF NOT EXISTS game_interactions_name ON game_interactions(account_id, game_id, name_key);
	`); err != nil {
		return err
	}
	return s.migrateAccounts()
}

// addColumn adds a column to an existing table once; databases created before the
// column existed get it on the next start.
func (s *Store) addColumn(table, column, def string) error {
	rows, err := s.db.Query(`SELECT name FROM pragma_table_info(?)`, table)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return err
		}
		if name == column {
			return nil
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	_, err = s.db.Exec(`ALTER TABLE ` + table + ` ADD COLUMN ` + column + ` ` + def)
	return err
}

// InsertGift records a gift. Returns false when the trxId already exists.
func (s *Store) InsertGift(g Gift) (bool, error) {
	res, err := s.db.Exec(`
		INSERT INTO gifts (trx_id, user_id, username, sender, gift_name, action, kotoran, coins, amount, job_id, route, status, received_at, game_id, power, session)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)
		ON CONFLICT(trx_id) DO NOTHING`,
		g.TrxID, g.UserID, g.Username, g.Sender, g.GiftName, g.Action, g.Value, g.Coins, g.Amount, g.JobID, g.Route,
		g.ReceivedAt.UnixMilli(), gameOr(g.GameID), g.Power, g.Session)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func (s *Store) MarkDelivered(trxID, jobID, route string) error {
	_, err := s.db.Exec(`
		UPDATE gifts SET status='delivered', job_id=?, route=?, delivered_at=?
		WHERE trx_id=? AND status='queued'`, jobID, route, time.Now().UnixMilli(), trxID)
	return err
}

// MarkFailed takes a gift out of the queue after its route keeps rejecting it,
// so it stops being retried. It stays visible on the dashboard as "failed".
func (s *Store) MarkFailed(trxID, route string) error {
	_, err := s.db.Exec(`UPDATE gifts SET status='failed', route=? WHERE trx_id=? AND status='queued'`, route, trxID)
	return err
}

// AckMarks gifts the game server confirmed. Returns how many rows changed.
func (s *Store) Ack(trxIDs []string) (int, error) {
	if len(trxIDs) == 0 {
		return 0, nil
	}
	// one transaction: a batch of acks is one write instead of one per gift
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	stmt, err := tx.Prepare(`UPDATE gifts SET status='acked', acked_at=? WHERE trx_id=? AND status!='acked' AND game_id='bloxvacuum'`)
	if err != nil {
		return 0, err
	}
	defer stmt.Close()
	n := 0
	now := time.Now().UnixMilli()
	for _, id := range trxIDs {
		res, err := stmt.Exec(now, id)
		if err != nil {
			return 0, err
		}
		c, _ := res.RowsAffected()
		n += int(c)
	}
	return n, tx.Commit()
}

// DefaultGame is the game of the original bridge (MessagingService, long-poll, MemoryStore).
const DefaultGame = "bloxvacuum"

func gameOr(id string) string {
	if id == "" {
		return DefaultGame
	}
	return id
}

const giftCols = `trx_id, user_id, username, sender, gift_name, action, kotoran, coins, amount, job_id, received_at, game_id, power, session`

// Pending returns Blox Vacuum's queued gifts, oldest first. Other games collect theirs by polling.
func (s *Store) Pending(limit int) ([]Gift, error) {
	rows, err := s.db.Query(`
		SELECT `+giftCols+`
		FROM gifts WHERE status='queued' AND game_id='bloxvacuum' ORDER BY received_at LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanGifts(rows)
}

// Unacked returns one server's gifts that the game has not confirmed yet, both still
// queued and already published. A MessagingService publish is fire-and-forget (a server
// that is restarting, or a Studio playtest, never hears it), so the game's poll picks up
// whatever the publish missed. The game drops duplicates by trxId.
func (s *Store) Unacked(jobID string, since time.Time, limit int) ([]Gift, error) {
	return s.UnackedFor(DefaultGame, jobID, since, limit)
}

// UnackedFor is Unacked for one game's server.
func (s *Store) UnackedFor(gameID, jobID string, since time.Time, limit int) ([]Gift, error) {
	rows, err := s.db.Query(`
		SELECT `+giftCols+`
		FROM gifts WHERE game_id=? AND job_id=? AND status IN ('queued','delivered') AND received_at>=?
		AND (game_id='bloxvacuum' OR EXISTS (SELECT 1 FROM presence_v2 p WHERE p.user_id=gifts.user_id AND p.session=gifts.session AND p.game_id=gifts.game_id AND p.job_id=gifts.job_id))
		ORDER BY received_at LIMIT ?`, gameOr(gameID), jobID, since.UnixMilli(), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanGifts(rows)
}

// AckFor confirms gifts of one game's server; ids from another game or server are ignored.
func (s *Store) AckFor(gameID, jobID string, trxIDs []string) (int, error) {
	n := 0
	now := time.Now().UnixMilli()
	for _, id := range trxIDs {
		res, err := s.db.Exec(`UPDATE gifts SET status='acked', acked_at=? WHERE trx_id=? AND game_id=? AND job_id=? AND status!='acked'`,
			now, id, gameOr(gameID), jobID)
		if err != nil {
			return n, err
		}
		c, _ := res.RowsAffected()
		n += int(c)
	}
	return n, nil
}

// Recent returns the newest gifts for the dashboard.
func (s *Store) Recent(limit int) ([]Gift, error) {
	rows, err := s.db.Query(`
		SELECT trx_id, user_id, username, sender, gift_name, action, kotoran, coins, amount, job_id, route, status, received_at
		FROM gifts ORDER BY received_at DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Gift
	for rows.Next() {
		var g Gift
		var recv int64
		if err := rows.Scan(&g.TrxID, &g.UserID, &g.Username, &g.Sender, &g.GiftName, &g.Action, &g.Value, &g.Coins, &g.Amount, &g.JobID, &g.Route, &g.Status, &recv); err != nil {
			return nil, err
		}
		g.ReceivedAt = time.UnixMilli(recv)
		out = append(out, g)
	}
	return out, rows.Err()
}

func scanGifts(rows *sql.Rows) ([]Gift, error) {
	var out []Gift
	for rows.Next() {
		var g Gift
		var recv int64
		if err := rows.Scan(&g.TrxID, &g.UserID, &g.Username, &g.Sender, &g.GiftName, &g.Action, &g.Value, &g.Coins, &g.Amount, &g.JobID, &recv, &g.GameID, &g.Power, &g.Session); err != nil {
			return nil, err
		}
		g.ReceivedAt = time.UnixMilli(recv)
		out = append(out, g)
	}
	return out, rows.Err()
}

func (s *Store) CountSince(since time.Time) (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM gifts WHERE received_at>=?`, since.UnixMilli()).Scan(&n)
	return n, err
}

func (s *Store) UpsertPresence(p ServerPresence) error {
	_, err := s.db.Exec(`
		INSERT INTO presence_v2 (job_id, user_id, username, updated_at, game_id, session) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET job_id=excluded.job_id, username=excluded.username, updated_at=excluded.updated_at,
			game_id=excluded.game_id, session=excluded.session`,
		p.JobID, p.UserID, p.Username, p.UpdatedAt.UnixMilli(), gameOr(p.GameID), p.Session)
	return err
}

// DeletePresence removes one player's row (userID != 0) or every row of a server
// that is shutting down (userID == 0). Rows are only removed for the server that
// owns them, so a player who already moved on is not erased by their old server.
func (s *Store) DeletePresence(jobID string, userID int64) error {
	if userID == 0 {
		_, err := s.db.Exec(`DELETE FROM presence_v2 WHERE job_id=? AND game_id='bloxvacuum'`, jobID)
		return err
	}
	_, err := s.db.Exec(`DELETE FROM presence_v2 WHERE job_id=? AND user_id=? AND game_id='bloxvacuum'`, jobID, userID)
	return err
}

// DeletePresenceSession removes one game bridge player only while the row still belongs to
// that login, so a late goodbye never erases a newer session or another game.
func (s *Store) DeletePresenceSession(gameID, jobID string, userID int64, session string) error {
	_, err := s.db.Exec(`DELETE FROM presence_v2 WHERE game_id=? AND job_id=? AND user_id=? AND session=?`,
		gameOr(gameID), jobID, userID, session)
	return err
}

// FreshPresence returns servers that reported within ttl.
// PresenceFor reports whether one Roblox user is in a game server that reported recently.
func (s *Store) PresenceFor(userID int64, ttl time.Duration) (ServerPresence, bool, error) {
	var p ServerPresence
	var upd int64
	err := s.db.QueryRow(`SELECT job_id, user_id, username, updated_at, game_id, session FROM presence_v2
		WHERE user_id=? AND updated_at>=? ORDER BY updated_at DESC LIMIT 1`,
		userID, time.Now().Add(-ttl).UnixMilli()).Scan(&p.JobID, &p.UserID, &p.Username, &upd, &p.GameID, &p.Session)
	if err == sql.ErrNoRows {
		return ServerPresence{}, false, nil
	}
	if err != nil {
		return ServerPresence{}, false, err
	}
	p.UpdatedAt = time.UnixMilli(upd)
	return p, true, nil
}

func (s *Store) FreshPresence(ttl time.Duration) ([]ServerPresence, error) {
	rows, err := s.db.Query(`SELECT job_id, user_id, username, updated_at, game_id, session FROM presence_v2 WHERE updated_at>=? ORDER BY updated_at DESC`,
		time.Now().Add(-ttl).UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ServerPresence
	for rows.Next() {
		var p ServerPresence
		var upd int64
		if err := rows.Scan(&p.JobID, &p.UserID, &p.Username, &upd, &p.GameID, &p.Session); err != nil {
			return nil, err
		}
		p.UpdatedAt = time.UnixMilli(upd)
		out = append(out, p)
	}
	return out, rows.Err()
}

// PruneGifts deletes gifts received before the cutoff, so the database stays small.
func (s *Store) PruneGifts(before time.Time) (int64, error) {
	res, err := s.db.Exec(`DELETE FROM gifts WHERE received_at<?`, before.UnixMilli())
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// PrunePresence removes servers silent for longer than ttl.
func (s *Store) PrunePresence(ttl time.Duration) error {
	_, err := s.db.Exec(`DELETE FROM presence_v2 WHERE updated_at<?`, time.Now().Add(-ttl).UnixMilli())
	return err
}

func (s *Store) UpsertLink(l Link) error {
	_, err := s.db.Exec(`
		INSERT INTO links (user_id, username, tiktok_username, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET username=excluded.username, tiktok_username=excluded.tiktok_username, updated_at=excluded.updated_at`,
		l.UserID, l.Username, l.TikTokUsername, l.UpdatedAt.UnixMilli())
	return err
}

func (s *Store) DeleteLink(userID int64) error {
	_, err := s.db.Exec(`DELETE FROM links WHERE user_id=?`, userID)
	return err
}

func (s *Store) Links() ([]Link, error) {
	rows, err := s.db.Query(`SELECT user_id, username, tiktok_username, updated_at, COALESCE(account_id, 0) FROM links ORDER BY username`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Link
	for rows.Next() {
		var l Link
		var upd int64
		if err := rows.Scan(&l.UserID, &l.Username, &l.TikTokUsername, &upd, &l.AccountID); err != nil {
			return nil, err
		}
		l.UpdatedAt = time.UnixMilli(upd)
		out = append(out, l)
	}
	return out, rows.Err()
}

// FindLink resolves a TikTok account to the Roblox account it was linked to.
func (s *Store) FindLink(tiktokUsername string) (Link, bool, error) {
	var l Link
	var upd int64
	err := s.db.QueryRow(`SELECT user_id, username, tiktok_username, updated_at, COALESCE(account_id, 0) FROM links WHERE tiktok_username=?`,
		tiktokUsername).Scan(&l.UserID, &l.Username, &l.TikTokUsername, &upd, &l.AccountID)
	if err == sql.ErrNoRows {
		return l, false, nil
	}
	l.UpdatedAt = time.UnixMilli(upd)
	return l, err == nil, err
}
