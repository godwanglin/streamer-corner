package store

import (
	"path/filepath"
	"testing"
)

// Saving the account link rewrites the links row; the donation settings in that row must survive.
func TestSaveAccountLinkKeepsDonationSettings(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	acc, err := s.CreateAccount("tester", "x")
	if err != nil {
		t.Fatal(err)
	}
	link := Link{UserID: 42, Username: "Player42", TikTokUsername: "player42"}
	if err := s.SaveAccountLink(acc.ID, link); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetSaweriaKey(acc.ID, "abcdefgh1234"); err != nil {
		t.Fatal(err)
	}
	if err := s.SetSociabuzzChannel(acc.ID, "5223662971"); err != nil {
		t.Fatal(err)
	}
	token, _, err := s.EnsureSociabuzzToken(acc.ID)
	if err != nil {
		t.Fatal(err)
	}

	link.TikTokUsername = "renamed"
	if err := s.SaveAccountLink(acc.ID, link); err != nil {
		t.Fatal(err)
	}

	if key, _ := s.SaweriaKey(acc.ID); key != "abcdefgh1234" {
		t.Errorf("saweria key lost: %q", key)
	}
	if ch, _ := s.SociabuzzChannels(); ch[acc.ID] != "5223662971" {
		t.Errorf("sociabuzz channel lost: %q", ch[acc.ID])
	}
	if got, _, _ := s.EnsureSociabuzzToken(acc.ID); got != token {
		t.Error("sociabuzz token changed")
	}
}
