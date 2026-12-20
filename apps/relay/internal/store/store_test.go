package store

import (
	"errors"
	"fmt"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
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

func TestLiveTunnelCountConsistency(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}

	assertLive := func(step string, want int) {
		t.Helper()
		var dbLive int
		if err := s.db.View(func(tx *bolt.Tx) error {
			var err error
			dbLive, err = liveCount(tx.Bucket(tunnelsBucket))
			return err
		}); err != nil {
			t.Fatalf("%s: db liveCount: %v", step, err)
		}
		if s.liveTunnels != want || dbLive != want {
			t.Fatalf("%s: liveTunnels=%d dbLive=%d, want %d", step, s.liveTunnels, dbLive, want)
		}
	}

	t0 := time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)
	assertLive("initial", 0)

	// Register new slug.
	if _, created, err := s.Register("alpha", "key-a", "", 3, t0); err != nil || !created {
		t.Fatalf("Register alpha: created=%v err=%v", created, err)
	}
	assertLive("after alpha", 1)

	// Idempotent re-register does not increment.
	if _, created, err := s.Register("alpha", "key-a", "", 3, t0.Add(time.Minute)); err != nil || created {
		t.Fatalf("idempotent alpha: created=%v err=%v", created, err)
	}
	assertLive("after idempotent alpha", 1)

	// Conflict by another key does not increment.
	if _, _, err := s.Register("alpha", "key-b", "", 3, t0); !errors.Is(err, ErrSlugTaken) {
		t.Fatalf("conflict alpha: err=%v, want ErrSlugTaken", err)
	}
	assertLive("after conflict alpha", 1)

	// RegisterAuto increments.
	autoIdx := 0
	autoRec, err := s.RegisterAuto("key-b", "", 3, t0, func() string {
		autoIdx++
		return fmt.Sprintf("auto-%d", autoIdx)
	})
	if err != nil {
		t.Fatalf("RegisterAuto: %v", err)
	}
	assertLive("after auto", 2)

	// Fill capacity to 3.
	if _, _, err := s.Register("gamma", "key-c", "", 3, t0); err != nil {
		t.Fatalf("Register gamma: %v", err)
	}
	assertLive("at capacity", 3)

	// Further Register / RegisterAuto fail with ErrMaxTunnelsReached.
	if _, _, err := s.Register("delta", "key-d", "", 3, t0); !errors.Is(err, ErrMaxTunnelsReached) {
		t.Fatalf("Register over cap = %v, want ErrMaxTunnelsReached", err)
	}
	if _, err := s.RegisterAuto("key-d", "", 3, t0, func() string { return "auto-over" }); !errors.Is(err, ErrMaxTunnelsReached) {
		t.Fatalf("RegisterAuto over cap = %v, want ErrMaxTunnelsReached", err)
	}
	assertLive("after rejected over cap", 3)

	// Idempotent re-register of an existing live slug still works at capacity.
	if _, created, err := s.Register("alpha", "key-a", "", 3, t0.Add(2*time.Minute)); err != nil || created {
		t.Fatalf("idempotent at cap: created=%v err=%v", created, err)
	}
	assertLive("after idempotent at cap", 3)

	// Banning keeps the record counted toward live capacity and immune to reaping.
	if _, err := s.SetBanned("gamma", true, "abuse", t0); err != nil {
		t.Fatalf("SetBanned gamma: %v", err)
	}
	assertLive("after ban gamma", 3)

	// ReapIdle skips active ("alpha") and banned ("gamma"), expires autoRec.
	reaped, err := s.ReapIdle(t0.Add(48*time.Hour), map[string]bool{"alpha": true})
	if err != nil || len(reaped) != 1 || reaped[0] != autoRec.Slug {
		t.Fatalf("ReapIdle 1 = %v, %v", reaped, err)
	}
	assertLive("after reap auto", 2)

	// Deleting an already-expired tombstone must NOT decrement liveTunnels.
	if err := s.Delete(autoRec.Slug); err != nil {
		t.Fatalf("Delete expired tombstone: %v", err)
	}
	assertLive("after delete expired tombstone", 2)

	// ReapIdle expires alpha now that it is no longer active.
	reaped, err = s.ReapIdle(t0.Add(48*time.Hour), nil)
	if err != nil || len(reaped) != 1 || reaped[0] != "alpha" {
		t.Fatalf("ReapIdle 2 = %v, %v", reaped, err)
	}
	assertLive("after reap alpha", 1)

	// Reclaiming expired alpha respects capacity limit.
	if _, _, err := s.Register("alpha", "key-a", "", 1, t0.Add(72*time.Hour)); !errors.Is(err, ErrMaxTunnelsReached) {
		t.Fatalf("reclaim over cap = %v, want ErrMaxTunnelsReached", err)
	}
	assertLive("after blocked reclaim", 1)

	// Register a fresh slug and keep alpha as an expired tombstone across reopen.
	if _, _, err := s.Register("delta", "key-d", "", 2, t0.Add(72*time.Hour)); err != nil {
		t.Fatalf("Register delta: %v", err)
	}
	assertLive("after delta", 2)

	// Delete a live record decrements liveTunnels.
	if err := s.Delete("gamma"); err != nil {
		t.Fatalf("Delete live gamma: %v", err)
	}
	assertLive("after delete live gamma", 1)

	if err := s.Delete("does-not-exist"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Delete missing = %v, want ErrNotFound", err)
	}
	assertLive("after delete missing", 1)

	// Reopen store with 1 live ("delta") and 1 expired tombstone ("alpha"):
	// Open() must initialize liveTunnels to 1, not 2.
	if err := s.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	s, err = Open(dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer s.Close()
	assertLive("after reopen", 1)

	// Reclaiming alpha after reopen works and increments to 2.
	if _, created, err := s.Register("alpha", "key-a", "", 2, t0.Add(96*time.Hour)); err != nil || !created {
		t.Fatalf("reclaim alpha after reopen: created=%v err=%v", created, err)
	}
	assertLive("after reclaim alpha", 2)
}
