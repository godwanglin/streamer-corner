package store

import (
	"database/sql"
	"encoding/json"
	"time"
)

// Overlay is one browser-source page a streamer adds to TikTok LIVE Studio or OBS.
// Items is the validated layout JSON (see httpapi/overlays.go).
type Overlay struct {
	ID        int64           `json:"id"`
	AccountID int64           `json:"-"`
	Name      string          `json:"name"`
	Aspect    string          `json:"aspect"` // "16:9" or "9:16"
	Token     string          `json:"token"`  // secret part of the public URL
	Items     json.RawMessage `json:"items"`
	UpdatedAt time.Time       `json:"updatedAt"`
}

// Asset is an image a streamer uploaded for their overlays. The file lives on disk under
// DATA_DIR/overlay-assets/<id>; the id is random, so its URL can't be guessed.
type Asset struct {
	ID        string    `json:"id"`
	AccountID int64     `json:"-"`
	Name      string    `json:"name"`
	Mime      string    `json:"mime"`
	Size      int64     `json:"size"`
	CreatedAt time.Time `json:"createdAt"`
}

func (s *Store) migrateOverlays() error {
	_, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS overlays (
			id         INTEGER PRIMARY KEY AUTOINCREMENT,
			account_id INTEGER NOT NULL,
			name       TEXT NOT NULL,
			aspect     TEXT NOT NULL,
			token      TEXT NOT NULL UNIQUE,
			items      TEXT NOT NULL DEFAULT '[]',
			updated_at INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS overlays_account ON overlays(account_id);
		CREATE TABLE IF NOT EXISTS overlay_assets (
			id         TEXT PRIMARY KEY,
			account_id INTEGER NOT NULL,
			name       TEXT NOT NULL,
			mime       TEXT NOT NULL,
			size       INTEGER NOT NULL,
			created_at INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS overlay_assets_account ON overlay_assets(account_id);
	`)
	if err != nil {
		return err
	}
	return s.migrateDonationStyles()
}

const overlayCols = `id, account_id, name, aspect, token, items, updated_at`

func scanOverlay(row interface{ Scan(...any) error }) (Overlay, error) {
	var o Overlay
	var items string
	var upd int64
	if err := row.Scan(&o.ID, &o.AccountID, &o.Name, &o.Aspect, &o.Token, &items, &upd); err != nil {
		return o, err
	}
	o.Items = json.RawMessage(items)
	o.UpdatedAt = time.UnixMilli(upd)
	return o, nil
}

func (s *Store) Overlays(accountID int64) ([]Overlay, error) {
	rows, err := s.db.Query(`SELECT `+overlayCols+` FROM overlays WHERE account_id=? ORDER BY id`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Overlay{}
	for rows.Next() {
		o, err := scanOverlay(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

func (s *Store) CountOverlays(accountID int64) (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM overlays WHERE account_id=?`, accountID).Scan(&n)
	return n, err
}

// Overlay returns one of the account's overlays (ErrNotFound for someone else's).
func (s *Store) Overlay(accountID, id int64) (Overlay, error) {
	o, err := scanOverlay(s.db.QueryRow(`SELECT `+overlayCols+` FROM overlays WHERE id=? AND account_id=?`, id, accountID))
	if err == sql.ErrNoRows {
		return o, ErrNotFound
	}
	return o, err
}

func (s *Store) OverlayByToken(token string) (Overlay, error) {
	o, err := scanOverlay(s.db.QueryRow(`SELECT `+overlayCols+` FROM overlays WHERE token=?`, token))
	if err == sql.ErrNoRows {
		return o, ErrNotFound
	}
	return o, err
}

func (s *Store) CreateOverlay(o Overlay) (Overlay, error) {
	o.UpdatedAt = time.Now()
	if len(o.Items) == 0 {
		o.Items = json.RawMessage("[]")
	}
	res, err := s.db.Exec(`INSERT INTO overlays (account_id, name, aspect, token, items, updated_at) VALUES (?,?,?,?,?,?)`,
		o.AccountID, o.Name, o.Aspect, o.Token, string(o.Items), o.UpdatedAt.UnixMilli())
	if err != nil {
		return o, err
	}
	o.ID, err = res.LastInsertId()
	return o, err
}

func (s *Store) UpdateOverlay(o Overlay) error {
	res, err := s.db.Exec(`UPDATE overlays SET name=?, aspect=?, items=?, updated_at=? WHERE id=? AND account_id=?`,
		o.Name, o.Aspect, string(o.Items), time.Now().UnixMilli(), o.ID, o.AccountID)
	return oneRow(res, err)
}

func (s *Store) SetOverlayToken(accountID, id int64, token string) error {
	res, err := s.db.Exec(`UPDATE overlays SET token=?, updated_at=? WHERE id=? AND account_id=?`,
		token, time.Now().UnixMilli(), id, accountID)
	return oneRow(res, err)
}

func (s *Store) DeleteOverlay(accountID, id int64) error {
	res, err := s.db.Exec(`DELETE FROM overlays WHERE id=? AND account_id=?`, id, accountID)
	return oneRow(res, err)
}

func oneRow(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// ---------------------------------------------------------------- assets

func (s *Store) Assets(accountID int64) ([]Asset, error) {
	rows, err := s.db.Query(`SELECT id, account_id, name, mime, size, created_at FROM overlay_assets WHERE account_id=? ORDER BY created_at DESC`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Asset{}
	for rows.Next() {
		var a Asset
		var created int64
		if err := rows.Scan(&a.ID, &a.AccountID, &a.Name, &a.Mime, &a.Size, &created); err != nil {
			return nil, err
		}
		a.CreatedAt = time.UnixMilli(created)
		out = append(out, a)
	}
	return out, rows.Err()
}

// AssetUsage is how many files and bytes an account has uploaded.
func (s *Store) AssetUsage(accountID int64) (count int, bytes int64, err error) {
	err = s.db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(size),0) FROM overlay_assets WHERE account_id=?`, accountID).Scan(&count, &bytes)
	return
}

func (s *Store) AddAsset(a Asset) error {
	_, err := s.db.Exec(`INSERT INTO overlay_assets (id, account_id, name, mime, size, created_at) VALUES (?,?,?,?,?,?)`,
		a.ID, a.AccountID, a.Name, a.Mime, a.Size, a.CreatedAt.UnixMilli())
	return err
}

// Asset looks an asset up by id alone (public serving).
func (s *Store) Asset(id string) (Asset, error) {
	var a Asset
	var created int64
	err := s.db.QueryRow(`SELECT id, account_id, name, mime, size, created_at FROM overlay_assets WHERE id=?`, id).
		Scan(&a.ID, &a.AccountID, &a.Name, &a.Mime, &a.Size, &created)
	if err == sql.ErrNoRows {
		return a, ErrNotFound
	}
	a.CreatedAt = time.UnixMilli(created)
	return a, err
}

func (s *Store) DeleteAsset(accountID int64, id string) error {
	res, err := s.db.Exec(`DELETE FROM overlay_assets WHERE id=? AND account_id=?`, id, accountID)
	return oneRow(res, err)
}

// AccountForUser finds the panel account linked to a Roblox user (0 = none).
func (s *Store) AccountForUser(userID int64) (int64, error) {
	var id sql.NullInt64
	err := s.db.QueryRow(`SELECT account_id FROM links WHERE user_id=?`, userID).Scan(&id)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	return id.Int64, err
}
