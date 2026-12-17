package store

import (
	"path/filepath"
	"testing"
	"time"
)

func TestWardenExpiryAndIsolation(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	admin, err := s.CreateAccount("AdminTest", "unused")
	if err != nil {
		t.Fatal(err)
	}
	g := WardenGrant{Discord: "100000000000000001", Roblox: 21, Name: admin.Username, TikTok: "sample", Claim: "abcdef123456"}
	if n, err := s.SyncWarden([]WardenGrant{g}); err != nil || n != 1 {
		t.Fatal("adopted admin")
	}
	g.Name = "Sample"
	sync := func() {
		t.Helper()
		if n, err := s.SyncWarden([]WardenGrant{g}); err != nil || n != 0 {
			t.Fatal("sync", err)
		}
	}
	sync()
	issue := func() {
		t.Helper()
		if err := s.WardenTicket(g.Discord, g.Roblox, g.Claim, "ticket", 60); err != nil {
			t.Fatal(err)
		}
	}
	for _, duration := range []int{29, 301} {
		if s.WardenTicket(g.Discord, g.Roblox, g.Claim, "ticket", duration) == nil {
			t.Fatal("accepted invalid TTL")
		}
	}
	before := time.Now().Unix()
	if err := s.WardenTicket(g.Discord, g.Roblox, g.Claim, "ticket", 90); err != nil {
		t.Fatal(err)
	}
	var until int64
	if err := s.db.QueryRow("SELECT login_until FROM warden_accounts WHERE discord_id=?", g.Discord).Scan(&until); err != nil || until < before+90 || until > time.Now().Unix()+90 {
		t.Fatal("wrong TTL")
	}
	issue()
	if _, err = s.db.Exec("UPDATE warden_accounts SET login_until=unixepoch()"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.RedeemWarden("ticket", "session", time.Now().Add(time.Hour)); err == nil {
		t.Fatal("expired ticket worked")
	}
	issue()
	if _, err = s.RedeemWarden("ticket", "session", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	sync()
	if _, err = s.SessionAccount("session"); err != nil {
		t.Fatal("heartbeat revoked valid session")
	}
	if _, err = s.db.Exec("UPDATE warden_accounts SET valid_until=unixepoch()"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.SessionAccount("session"); err == nil {
		t.Fatal("expired access worked")
	}
	sync()
	if _, err = s.SessionAccount("session"); err == nil {
		t.Fatal("expired session restored")
	}
	if a, _, err := s.AccountForLogin(admin.Username); err != nil || a.Role != "admin" {
		t.Fatal("standalone login changed")
	}
}
