package store

// The live reader's history for the admin page (/admin/live-logs): when each account's TikTok
// LIVE was found, lost, blocked, which room it read. Only account numbers, states and short
// notes go in: never TikTok names, viewers or comments. Kept to the newest liveLogKeep rows.

const liveLogKeep = 5000

type LiveLog struct {
	ID        int64  `json:"id"`
	At        int64  `json:"at"` // unix ms
	AccountID int64  `json:"account"`
	Account   string `json:"name"` // panel username (admin only)
	State     string `json:"state"`
	Note      string `json:"note"`
	Room      string `json:"room"` // last digits of the TikTok room id, when known
}

func (s *Store) migrateLiveLog() error {
	_, err := s.db.Exec(`
		CREATE TABLE IF NOT EXISTS live_log (
			id         INTEGER PRIMARY KEY AUTOINCREMENT,
			at         INTEGER NOT NULL,
			account_id INTEGER NOT NULL,
			state      TEXT NOT NULL,
			note       TEXT NOT NULL,
			room       TEXT NOT NULL DEFAULT ''
		);
		CREATE INDEX IF NOT EXISTS live_log_account ON live_log(account_id, id);
	`)
	return err
}

// AddLiveLog stores one entry and now and then drops the oldest beyond liveLogKeep.
func (s *Store) AddLiveLog(e LiveLog) error {
	res, err := s.db.Exec(`INSERT INTO live_log (at, account_id, state, note, room) VALUES (?,?,?,?,?)`,
		e.At, e.AccountID, e.State, e.Note, e.Room)
	if err != nil {
		return err
	}
	if id, _ := res.LastInsertId(); id%100 == 0 {
		_, err = s.db.Exec(`DELETE FROM live_log WHERE id <= ?`, id-liveLogKeep)
	}
	return err
}

// LiveLogs returns up to limit entries older than before (0 = newest), newest first, for one
// account or (account 0) all of them.
func (s *Store) LiveLogs(account, before int64, limit int) ([]LiveLog, error) {
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	q := `SELECT l.id, l.at, l.account_id, COALESCE(a.username, ''), l.state, l.note, l.room
		FROM live_log l LEFT JOIN accounts a ON a.id = l.account_id WHERE 1=1`
	args := []any{}
	if account > 0 {
		q += ` AND l.account_id = ?`
		args = append(args, account)
	}
	if before > 0 {
		q += ` AND l.id < ?`
		args = append(args, before)
	}
	q += ` ORDER BY l.id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LiveLog{}
	for rows.Next() {
		var e LiveLog
		if err := rows.Scan(&e.ID, &e.At, &e.AccountID, &e.Account, &e.State, &e.Note, &e.Room); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// AccountNames maps account ids to panel usernames (admin views).
func (s *Store) AccountNames() (map[int64]string, error) {
	rows, err := s.db.Query(`SELECT id, username FROM accounts`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var id int64
		var name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		out[id] = name
	}
	return out, rows.Err()
}
