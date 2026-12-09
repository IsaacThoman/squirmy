package store

import (
	"errors"
	"testing"
	"time"
)

func TestExpiredSlugStaysWithItsKey(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if _, _, err := s.Register("old-library", "key-a", "", 1, start); err != nil {
		t.Fatal(err)
	}

	reaped, err := s.ReapIdle(start.Add(31*24*time.Hour), nil)
	if err != nil || len(reaped) != 1 {
		t.Fatalf("ReapIdle = %v, %v", reaped, err)
	}
	if _, err := s.Get("old-library"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired slug still routes: %v", err)
	}

	later := start.Add(40 * 24 * time.Hour)
	if _, _, err := s.Register("old-library", "key-b", "", 1, later); !errors.Is(err, ErrSlugTaken) {
		t.Fatalf("another key took an expired slug: %v", err)
	}
	// Expiry frees capacity for other names.
	if _, _, err := s.Register("new-library", "key-b", "", 1, later); err != nil {
		t.Fatalf("expired slug still counts toward capacity: %v", err)
	}
	if err := s.Delete("new-library"); err != nil {
		t.Fatal(err)
	}
	// The original key gets its name back.
	if _, created, err := s.Register("old-library", "key-a", "", 1, later); err != nil || !created {
		t.Fatalf("owner could not reclaim its slug: created=%v err=%v", created, err)
	}
	if _, err := s.Get("old-library"); err != nil {
		t.Fatalf("reclaimed slug does not route: %v", err)
	}
}
