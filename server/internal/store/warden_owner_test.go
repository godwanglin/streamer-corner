package store

import (
	"path/filepath"
	"testing"
	"time"
)

func TestOwnerRequiresPinnedIdentityAndCurrentLease(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "owner.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	a, err := s.CreateAccount("Owner", "localhash")
	if err != nil || a.Role != "admin" {
		t.Fatal("setup", err)
	}
	g := WardenGrant{Guild: "100000000000000002", Discord: "100000000000000001", Roblox: 42, Name: "Player", TikTok: "creator", Claim: "abcdef123456"}
	if err = s.SaveAccountLink(a.ID, Link{UserID: g.Roblox, Username: "OldName", TikTokUsername: g.TikTok}); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := s.db.Exec(sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO warden_accounts(account_id,discord_id,roblox_id,claim,valid_until) VALUES(?,?,?,?,0)", a.ID, g.Discord, g.Roblox, g.Claim)
	exec("INSERT INTO warden_legacy(account_id) VALUES(?)", a.ID)
	sync := func(grant WardenGrant) {
		t.Helper()
		if _, err := s.SyncWarden([]WardenGrant{grant}); err != nil {
			t.Fatal(err)
		}
	}
	sync(g)
	if s.WardenTicket(g, "denied") == nil {
		t.Fatal("unbound admin accepted")
	}
	exec("INSERT INTO warden_owner(account_id,guild_id,discord_id,roblox_id,claim) VALUES(?,?,?,?,?)", a.ID, g.Guild, g.Discord, g.Roblox, g.Claim)
	sync(g)
	wrong := g
	wrong.Guild = "100000000000000003"
	other := g
	other.Discord = "100000000000000004"
	changed := g
	changed.Claim = "abcdef123457"
	badID := g
	badID.Roblox++
	for _, bad := range []WardenGrant{wrong, other, changed, badID} {
		if s.WardenTicket(bad, "invalid") == nil {
			t.Fatal("identity mismatch accepted")
		}
	}
	if err = s.WardenTicket(g, "once"); err != nil {
		t.Fatal(err)
	}
	expiry := time.Now().Add(24 * time.Hour)
	owner, err := s.RedeemWarden("once", "login", expiry)
	if err != nil || owner.ID != a.ID || owner.Role != "admin" {
		t.Fatal("redeem", err)
	}
	if _, err = s.RedeemWarden("once", "reuse", expiry); err == nil {
		t.Fatal("ticket reused")
	}
	var until int64
	if err = s.db.QueryRow("SELECT expires_at FROM sessions WHERE token_hash='login'").Scan(&until); err != nil || until > time.Now().Add(time.Hour).UnixMilli() {
		t.Fatal("session lifetime")
	}
	sync(g)
	if _, err = s.SessionAccount("login"); err != nil {
		t.Fatal(err)
	}
	sync(wrong)
	if _, err = s.SessionAccount("login"); err == nil {
		t.Fatal("cross-guild renewal")
	}
	if s.WardenTicket(g, "after") == nil {
		t.Fatal("missing lease")
	}
	if _, hash, err := s.AccountForLogin("Owner"); err != nil || hash != "localhash" {
		t.Fatal("password login lost")
	}
	sync(g)
	if err = s.WardenTicket(g, "pending"); err != nil {
		t.Fatal(err)
	}
	sync(changed)
	if s.WardenTicket(changed, "manual") == nil {
		t.Fatal("manual record rotated owner approval")
	}
	changed.Approved = true
	sync(changed)
	if s.WardenTicket(g, "stale") == nil {
		t.Fatal("stale approval survived")
	}
	if err = s.WardenTicket(changed, "new"); err != nil {
		t.Fatal("renewed approval", err)
	}
	if _, err = s.RedeemWarden("new", "renewed", expiry); err != nil {
		t.Fatal(err)
	}
	wrong.Approved = true
	sync(wrong)
	if _, err = s.SessionAccount("renewed"); err == nil {
		t.Fatal("wrong guild retained access")
	}
	sync(changed)
	if err = s.WardenTicket(changed, "pending"); err != nil {
		t.Fatal(err)
	}
	exec("DELETE FROM warden_owner")
	if _, err = s.RedeemWarden("pending", "removed", expiry); err == nil {
		t.Fatal("revoked binding accepted")
	}
}
