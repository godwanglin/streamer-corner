package store

import (
	"database/sql"
	"errors"
	"strings"
	"time"

	"bloxvacuum-streamerpanel/internal/auth"
)

// Only explicit migrations may bind existing accounts. Never adopt an existing
// login by matching a mutable Roblox username or a public TikTok handle.
type WardenGrant struct {
	Approved bool   `json:"approved,omitempty"`
	Guild    string `json:"guild,omitempty"`
	Seconds  int    `json:"seconds,omitempty"`
	Discord  string `json:"discord"`
	Roblox   int64  `json:"roblox"`
	Name     string `json:"name"`
	TikTok   string `json:"tiktok"`
	Claim    string `json:"claim"`
}

func (s *Store) migrateWarden() error {
	_, err := s.db.Exec(`CREATE TABLE IF NOT EXISTS warden_accounts (
 account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
 discord_id TEXT NOT NULL UNIQUE, roblox_id INTEGER NOT NULL UNIQUE,
 claim TEXT NOT NULL, valid_until INTEGER NOT NULL,
 login_hash TEXT UNIQUE, login_until INTEGER NOT NULL DEFAULT 0
 );
 CREATE TABLE IF NOT EXISTS warden_legacy (
 account_id INTEGER PRIMARY KEY REFERENCES warden_accounts(account_id) ON DELETE CASCADE
 );
 CREATE TABLE IF NOT EXISTS warden_owner (
 account_id INTEGER PRIMARY KEY REFERENCES warden_legacy(account_id) ON DELETE CASCADE,
 discord_id TEXT NOT NULL UNIQUE, guild_id TEXT NOT NULL, roblox_id INTEGER NOT NULL UNIQUE,
 claim TEXT NOT NULL
 );
 CREATE VIEW IF NOT EXISTS warden_verified_owner AS
 SELECT o.account_id,o.guild_id FROM warden_owner o
 JOIN accounts a ON a.id=o.account_id AND a.role='admin'
 JOIN links l ON l.account_id=o.account_id AND l.user_id=o.roblox_id
 JOIN warden_accounts w ON w.account_id=o.account_id AND w.discord_id=o.discord_id
 AND w.roblox_id=o.roblox_id AND w.claim=o.claim;
 CREATE TABLE IF NOT EXISTS warden_sessions (
 token_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE
 );
 CREATE TRIGGER IF NOT EXISTS clear_warden_session AFTER DELETE ON sessions
 BEGIN DELETE FROM warden_sessions WHERE token_hash=OLD.token_hash; END; `)
	return err
}

// Expired leases fail closed even if communication with Warden is interrupted.
func (s *Store) SyncWarden(grants []WardenGrant) (int, error) {
	now := time.Now().Unix()
	until := now + 300
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	// Collect existing grants first. Revoke before provisioning new accounts,
	// so conflicts in a new account cannot retain a previous login.
	active := map[string]WardenGrant{}
	if err := filterOwnerGrants(tx, grants, active); err != nil {
		return 0, err
	}
	rows, err := tx.Query("SELECT w.account_id,w.discord_id,w.roblox_id,w.claim,w.valid_until,COALESCE(l.username,''),COALESCE(l.tiktok_username,''), w.account_id IN (SELECT account_id FROM warden_verified_owner) FROM warden_accounts w LEFT JOIN links l ON l.account_id=w.account_id AND l.user_id=w.roblox_id WHERE w.valid_until>0")
	if err != nil {
		return 0, err
	}
	var disable []int64
	for rows.Next() {
		var account, roblox, expires int64
		var discord, claim, name, tiktok string
		var isOwner bool
		if err := rows.Scan(&account, &discord, &roblox, &claim, &expires, &name, &tiktok, &isOwner); err != nil {
			rows.Close()
			return 0, err
		}
		next, ok := active[discord]
		if !ok || next.Roblox != roblox || next.Claim != claim || expires <= now {
			disable = append(disable, account)
		} else if isOwner || (next.Name == name && next.TikTok == tiktok) {
			delete(active, discord)
		} else {
			disable = append(disable, account)
		}
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, id := range disable {
		if _, err = tx.Exec("UPDATE warden_accounts SET valid_until=0,login_hash=NULL,login_until=0 WHERE account_id=?", id); err != nil {
			return 0, err
		}
		if _, err = tx.Exec("DELETE FROM sessions WHERE account_id=? AND (account_id NOT IN (SELECT account_id FROM warden_legacy) OR token_hash IN (SELECT token_hash FROM warden_sessions))", id); err != nil {
			return 0, err
		}
	}
	if _, err = tx.Exec("UPDATE warden_accounts SET valid_until=? WHERE valid_until>0", until); err != nil {
		return 0, err
	}
	if err = tx.Commit(); err != nil {
		return 0, err
	}
	conflicts := 0
	for _, g := range active {
		if err := s.provisionWarden(g, until); err != nil {
			if errors.Is(err, ErrTaken) || isUniqueErr(err) {
				conflicts++
				continue
			}
			return conflicts, err
		}
	}
	return conflicts, nil
}

func (s *Store) provisionWarden(g WardenGrant, until int64) error {
	var id, roblox int64
	err := s.db.QueryRow("SELECT account_id,roblox_id FROM warden_accounts WHERE discord_id=?", g.Discord).Scan(&id, &roblox)
	var hash string
	if err == sql.ErrNoRows {
		var conflict int
		if e := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM accounts WHERE username=?) OR EXISTS(SELECT 1 FROM links WHERE user_id=? OR tiktok_username=? COLLATE NOCASE)", g.Name, g.Roblox, g.TikTok).Scan(&conflict); e != nil {
			return e
		}
		if conflict != 0 {
			return ErrTaken
		}
		// Generate outside SQLite's single connection. The password is never returned.
		secret, _, e := auth.NewToken()
		if e != nil {
			return e
		}
		hash, e = auth.HashPassword(secret)
		if e != nil {
			return e
		}
	} else if err != nil {
		return err
	} else if roblox != g.Roblox {
		return ErrTaken
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := time.Now().UnixMilli()
	if id == 0 {
		res, err := tx.Exec("INSERT INTO accounts(username,password_hash,role,created_at) VALUES(?,?,'streamer',?)", g.Name, hash, now)
		if err != nil {
			return err
		}
		id, err = res.LastInsertId()
		if err != nil {
			return err
		}
		if _, err = tx.Exec("INSERT INTO warden_accounts(account_id,discord_id,roblox_id,claim,valid_until) VALUES(?,?,?,?,?)", id, g.Discord, g.Roblox, g.Claim, until); err != nil {
			return err
		}
		if _, err = tx.Exec("INSERT INTO links(user_id,username,tiktok_username,updated_at,account_id) VALUES(?,?,?,?,?)", g.Roblox, g.Name, g.TikTok, now, id); err != nil {
			return err
		}
	} else {
		var owner string
		if err = tx.QueryRow("SELECT role FROM accounts WHERE id=?", id).Scan(&owner); err != nil {
			return err
		}
		if owner == "admin" {
			// The previous lease was revoked by SyncWarden. Rotate both claim
			// references atomically, never the pinned owner or account IDs.
			if g.Approved && g.Claim != "" {
				res, err := tx.Exec(`UPDATE warden_owner SET claim=? WHERE account_id=? AND discord_id=? AND roblox_id=? AND guild_id=?
				 AND account_id IN (SELECT account_id FROM warden_verified_owner)`, g.Claim, id, g.Discord, g.Roblox, g.Guild)
				if err != nil {
					return err
				}
				if n, _ := res.RowsAffected(); n != 1 {
					return ErrTaken
				}
				if _, err = tx.Exec("UPDATE warden_accounts SET claim=?,login_hash=NULL,login_until=0 WHERE account_id=?", g.Claim, id); err != nil {
					return err
				}
			}
			res, err := tx.Exec(`UPDATE warden_accounts SET valid_until=? WHERE account_id=? AND claim=?
			 AND account_id IN (SELECT account_id FROM warden_verified_owner WHERE guild_id=?)`, until, id, g.Claim, g.Guild)
			if err != nil {
				return err
			}
			if n, err := res.RowsAffected(); err != nil || n != 1 {
				return ErrTaken
			}
			return tx.Commit()
		}
		if owner != "streamer" {
			return ErrTaken
		}
		res, err := tx.Exec("UPDATE links SET username=?,tiktok_username=?,updated_at=? WHERE account_id=? AND user_id=?", g.Name, g.TikTok, now, id, g.Roblox)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return ErrTaken
		}
		if _, err = tx.Exec("UPDATE warden_accounts SET valid_until=?,claim=? WHERE account_id=?", until, g.Claim, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// A matching standalone login is never a reason to issue a ticket.
func (s *Store) HasStandaloneLink(roblox int64) bool {
	var exists bool
	err := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM links WHERE user_id=? AND account_id NOT IN (SELECT account_id FROM warden_accounts))", roblox).Scan(&exists)
	return err == nil && exists
}

func (s *Store) WardenTicket(g WardenGrant, hash string) error {
	seconds := g.Seconds
	if seconds == 0 {
		seconds = 60
	}
	if seconds < 30 || seconds > 300 {
		return ErrNotFound
	}
	now := time.Now().Unix()
	res, err := s.db.Exec(`UPDATE warden_accounts SET login_hash=?,login_until=?
 WHERE discord_id=? AND roblox_id=? AND claim=? AND valid_until>?
 AND account_id IN (SELECT id FROM accounts WHERE role='streamer'
 UNION SELECT account_id FROM warden_verified_owner WHERE guild_id=?)`, hash, now+int64(seconds), g.Discord, g.Roblox, g.Claim, now, g.Guild)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrNotFound
	}
	return nil
}

// Consume the single-use ticket and create the session in one transaction.
func (s *Store) RedeemWarden(hash, session string, expires time.Time) (Account, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return Account{}, err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	var a Account
	var created int64
	err = tx.QueryRow(`SELECT a.id,a.username,a.role,a.created_at FROM accounts a JOIN warden_accounts w ON w.account_id=a.id
 WHERE w.login_hash=? AND w.login_until>? AND w.valid_until>? AND (a.role='streamer' OR a.id IN (SELECT account_id FROM warden_verified_owner))`, hash, now, now).Scan(&a.ID, &a.Username, &a.Role, &created)
	if err != nil {
		return Account{}, err
	}
	if a.Role == "admin" && expires.After(time.Now().Add(time.Hour)) {
		expires = time.Now().Add(time.Hour)
	}
	a.CreatedAt = time.UnixMilli(created)
	res, err := tx.Exec("UPDATE warden_accounts SET login_hash=NULL,login_until=0 WHERE login_hash=?", hash)
	if err != nil {
		return Account{}, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return Account{}, ErrNotFound
	}
	if _, err = tx.Exec("INSERT INTO sessions(token_hash,account_id,expires_at) VALUES(?,?,?)", session, a.ID, expires.UnixMilli()); err != nil {
		return Account{}, err
	}
	if _, err = tx.Exec("INSERT INTO warden_sessions(token_hash) VALUES(?)", session); err != nil {
		return Account{}, err
	}
	return a, tx.Commit()
}

func checkManagedLink(tx *sql.Tx, id int64, l Link) error {
	var roblox int64
	var tiktok string
	err := tx.QueryRow("SELECT w.roblox_id,COALESCE(l.tiktok_username,'') FROM warden_accounts w LEFT JOIN links l ON w.account_id=l.account_id WHERE w.account_id=?", id).Scan(&roblox, &tiktok)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	if roblox != l.UserID || !strings.EqualFold(tiktok, l.TikTokUsername) {
		return ErrTaken
	}
	return nil
}
