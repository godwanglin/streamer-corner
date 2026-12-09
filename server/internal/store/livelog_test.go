package store

import (
	"path/filepath"
	"testing"
)

func TestLiveLogs(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for i := 0; i < 5; i++ {
		acc := int64(1 + i%2)
		if err := s.AddLiveLog(LiveLog{At: int64(i), AccountID: acc, State: "live", Note: "n", Room: "123456"}); err != nil {
			t.Fatal(err)
		}
	}
	all, err := s.LiveLogs(0, 0, 0)
	if err != nil || len(all) != 5 || all[0].At != 4 {
		t.Fatalf("all: %v %+v", err, all)
	}
	one, _ := s.LiveLogs(2, 0, 0)
	if len(one) != 2 {
		t.Fatalf("account 2: %+v", one)
	}
	page, _ := s.LiveLogs(0, all[1].ID, 2)
	if len(page) != 2 || page[0].ID >= all[1].ID {
		t.Fatalf("page: %+v", page)
	}
}
