package store

import (
	"path/filepath"
	"testing"
	"time"
)

func TestLegacyPasswordAndDiscordSessions(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err = s.CreateAccount("Owner", "unused"); err != nil {
		t.Fatal(err)
	}
	a, err := s.CreateAccount("Old", "oldhash")
	if err != nil {
		t.Fatal(err)
	}
	if err = s.SaveAccountLink(a.ID, Link{UserID: 21, Username: "Player", TikTokUsername: "creator"}); err != nil {
		t.Fatal(err)
	}
	g := WardenGrant{Discord: "100000000000000001", Roblox: 21, Name: "Player", TikTok: "creator", Claim: "abcdef123456"}
	if !s.HasStandaloneLink(21) {
		t.Fatal("missing standalone login")
	}
	if n, err := s.SyncWarden([]WardenGrant{g}); err != nil || n != 1 {
		t.Fatal("unapproved adoption", err)
	}
	if _, err = s.db.Exec("INSERT INTO warden_accounts(account_id,discord_id,roblox_id,claim,valid_until) VALUES(?,?,21,'',0)", a.ID, g.Discord); err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec("INSERT INTO warden_legacy(account_id) VALUES(?)", a.ID); err != nil {
		t.Fatal(err)
	}
	if n, err := s.SyncWarden([]WardenGrant{g}); err != nil || n != 0 {
		t.Fatal("sync", err)
	}
	if _, h, err := s.AccountForLogin("Old"); err != nil || h != "oldhash" {
		t.Fatal("password lost")
	}
	until := time.Now().Add(time.Hour)
	if err = s.CreateSession("password-session", a.ID, until); err != nil {
		t.Fatal(err)
	}
	if err = s.WardenTicket(g.Discord, 21, g.Claim, "ticket", 60); err != nil {
		t.Fatal(err)
	}
	if _, err = s.RedeemWarden("ticket", "discord-session", until); err != nil {
		t.Fatal(err)
	}
	if _, err = s.SyncWarden(nil); err != nil {
		t.Fatal(err)
	}
	if _, err = s.SessionAccount("discord-session"); err == nil {
		t.Fatal("revoked Discord session survived")
	}
	if _, err = s.SessionAccount("password-session"); err != nil {
		t.Fatal("password session removed")
	}
}
