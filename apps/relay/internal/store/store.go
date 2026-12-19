package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	bolt "go.etcd.io/bbolt"
)

var (
	tunnelsBucket = []byte("tunnels")

	ErrNotFound          = errors.New("tunnel not found")
	ErrSlugTaken         = errors.New("slug already registered to another key")
	ErrBanned            = errors.New("slug is banned")
	ErrMaxTunnelsReached = errors.New("relay tunnel capacity reached")
)

// TunnelRecord is the durable registry entry for a claimed slug.
type TunnelRecord struct {
	Slug            string    `json:"slug"`
	PublicKey       string    `json:"publicKey"`
	RequestedDomain string    `json:"requestedDomain,omitempty"`
	CreatedAt       time.Time `json:"createdAt"`
	LastSeenAt      time.Time `json:"lastSeenAt"`
	Banned          bool      `json:"banned"`
	BannedAt        time.Time `json:"bannedAt,omitempty"`
	BanReason       string    `json:"banReason,omitempty"`
	TotalBytesIn    int64     `json:"totalBytesIn"`
	TotalBytesOut   int64     `json:"totalBytesOut"`
	// Expired marks a slug the idle reaper retired. The record stays as a tombstone so
	// the name can only ever go back to the same key: clients of the old server still
	// hold its address and send their sign-in tokens to it.
	Expired   bool      `json:"expired,omitempty"`
	ExpiredAt time.Time `json:"expiredAt,omitempty"`
}

// Store persists registered tunnels in a pure-Go bbolt database.
type Store struct {
	db          *bolt.DB
	liveMu      sync.Mutex
	liveTunnels int
}

// Open initializes or opens the bbolt database inside dataDir.
func Open(dataDir string) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create relay data dir: %w", err)
	}
	dbPath := filepath.Join(dataDir, "registry.db")
	db, err := bolt.Open(dbPath, 0o600, &bolt.Options{Timeout: 5 * time.Second})
	if err != nil {
		return nil, fmt.Errorf("open registry db: %w", err)
	}
	var live int
	if err := db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(tunnelsBucket)
		if err != nil {
			return err
		}
		live, err = liveCount(b)
		return err
	}); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("initialize registry bucket: %w", err)
	}
	return &Store{db: db, liveTunnels: live}, nil
}

// Close closes the underlying database.
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

// Get fetches a single tunnel record by slug.
func (s *Store) Get(slug string) (*TunnelRecord, error) {
	var rec *TunnelRecord
	err := s.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(tunnelsBucket)
		raw := b.Get([]byte(slug))
		if raw == nil {
			return ErrNotFound
		}
		var r TunnelRecord
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		if r.Expired {
			return ErrNotFound
		}
		rec = &r
		return nil
	})
	if err != nil {
		return nil, err
	}
	return rec, nil
}

// liveCount counts registrations that are not expired tombstones.
func liveCount(b *bolt.Bucket) (int, error) {
	n := 0
	err := b.ForEach(func(_, v []byte) error {
		var r TunnelRecord
		if err := json.Unmarshal(v, &r); err != nil {
			return err
		}
		if !r.Expired {
			n++
		}
		return nil
	})
	return n, err
}

// List returns all registered tunnel records ordered by slug.
func (s *Store) List() ([]*TunnelRecord, error) {
	var out []*TunnelRecord
	err := s.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(tunnelsBucket)
		return b.ForEach(func(_, v []byte) error {
			var r TunnelRecord
			if err := json.Unmarshal(v, &r); err != nil {
				return err
			}
			out = append(out, &r)
			return nil
		})
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Register claims slug for publicKey, or confirms ownership idempotently if
// already registered to the same publicKey.
func (s *Store) Register(slug, publicKey, requestedDomain string, maxTunnels int, now time.Time) (*TunnelRecord, bool, error) {
	now = now.UTC()
	var (
		rec     *TunnelRecord
		created bool
		delta   int
	)
	s.liveMu.Lock()
	defer s.liveMu.Unlock()

	err := s.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(tunnelsBucket)
		key := []byte(slug)
		if existing := b.Get(key); existing != nil {
			var r TunnelRecord
			if err := json.Unmarshal(existing, &r); err != nil {
				return err
			}
			if r.Banned {
				return ErrBanned
			}
			if r.PublicKey != publicKey {
				return ErrSlugTaken
			}
			if r.Expired {
				if err := s.checkCapacityLocked(maxTunnels); err != nil {
					return err
				}
				r.Expired = false
				r.ExpiredAt = time.Time{}
				created = true
				delta = 1
			}
			r.LastSeenAt = now
			if requestedDomain != "" {
				r.RequestedDomain = requestedDomain
			}
			buf, err := json.Marshal(&r)
			if err != nil {
				return err
			}
			if err := b.Put(key, buf); err != nil {
				return err
			}
			rec = &r
			return nil
		}

		if err := s.checkCapacityLocked(maxTunnels); err != nil {
			return err
		}

		r := TunnelRecord{
			Slug:            slug,
			PublicKey:       publicKey,
			RequestedDomain: requestedDomain,
			CreatedAt:       now,
			LastSeenAt:      now,
		}
		buf, err := json.Marshal(&r)
		if err != nil {
			return err
		}
		if err := b.Put(key, buf); err != nil {
			return err
		}
		rec = &r
		created = true
		delta = 1
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	s.liveTunnels += delta
	return rec, created, nil
}

func (s *Store) checkCapacityLocked(maxTunnels int) error {
	if maxTunnels <= 0 {
		return nil
	}
	if s.liveTunnels >= maxTunnels {
		return ErrMaxTunnelsReached
	}
	return nil
}

// RegisterAuto generates a free slug using gen and registers it atomically.
func (s *Store) RegisterAuto(publicKey, requestedDomain string, maxTunnels int, now time.Time, gen func() string) (*TunnelRecord, error) {
	now = now.UTC()
	var rec *TunnelRecord
	s.liveMu.Lock()
	defer s.liveMu.Unlock()

	err := s.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(tunnelsBucket)
		if err := s.checkCapacityLocked(maxTunnels); err != nil {
			return err
		}

		var slug string
		for i := 0; i < 16; i++ {
			candidate := gen()
			if b.Get([]byte(candidate)) == nil {
				slug = candidate
				break
			}
		}
		if slug == "" {
			return errors.New("could not allocate unique slug")
		}

		r := TunnelRecord{
			Slug:            slug,
			PublicKey:       publicKey,
			RequestedDomain: requestedDomain,
			CreatedAt:       now,
			LastSeenAt:      now,
		}
		buf, err := json.Marshal(&r)
		if err != nil {
			return err
		}
		if err := b.Put([]byte(slug), buf); err != nil {
			return err
		}
		rec = &r
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.liveTunnels++
	return rec, nil
}

// Touch updates LastSeenAt for an existing slug.
func (s *Store) Touch(slug string, now time.Time) error {
	now = now.UTC()
	return s.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(tunnelsBucket)
		key := []byte(slug)
		raw := b.Get(key)
		if raw == nil {
			return ErrNotFound
		}
		var r TunnelRecord
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		r.LastSeenAt = now
		buf, err := json.Marshal(&r)
		if err != nil {
			return err
		}
		return b.Put(key, buf)
	})
}

// AddBytes persists traffic byte deltas and updates LastSeenAt for slug.
func (s *Store) AddBytes(slug string, in, out int64, now time.Time) error {
	if in == 0 && out == 0 {
		return s.Touch(slug, now)
	}
	now = now.UTC()
	return s.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(tunnelsBucket)
		key := []byte(slug)
		raw := b.Get(key)
		if raw == nil {
			return ErrNotFound
		}
		var r TunnelRecord
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		r.TotalBytesIn += in
		r.TotalBytesOut += out
		r.LastSeenAt = now
		buf, err := json.Marshal(&r)
		if err != nil {
			return err
		}
		return b.Put(key, buf)
	})
}

// SetBanned toggles the banned status of a registered slug.
func (s *Store) SetBanned(slug string, banned bool, reason string, now time.Time) (*TunnelRecord, error) {
	now = now.UTC()
	var rec *TunnelRecord
	err := s.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(tunnelsBucket)
		key := []byte(slug)
		raw := b.Get(key)
		if raw == nil {
			return ErrNotFound
		}
		var r TunnelRecord
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		r.Banned = banned
		if banned {
			r.BannedAt = now
			r.BanReason = reason
		} else {
			r.BannedAt = time.Time{}
			r.BanReason = ""
		}
		buf, err := json.Marshal(&r)
		if err != nil {
			return err
		}
		if err := b.Put(key, buf); err != nil {
			return err
		}
		rec = &r
		return nil
	})
	if err != nil {
		return nil, err
	}
	return rec, nil
}

// Delete removes a registered slug from the store.
func (s *Store) Delete(slug string) error {
	s.liveMu.Lock()
	defer s.liveMu.Unlock()

	var wasLive bool
	err := s.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(tunnelsBucket)
		key := []byte(slug)
		raw := b.Get(key)
		if raw == nil {
			return ErrNotFound
		}
		var r TunnelRecord
		if err := json.Unmarshal(raw, &r); err != nil {
			return err
		}
		wasLive = !r.Expired
		return b.Delete(key)
	})
	if err != nil {
		return err
	}
	if wasLive {
		s.liveTunnels--
	}
	return nil
}

// ReapIdle expires non-banned, non-active slugs whose last activity is older than
// cutoff and returns them. An expired slug stops counting toward capacity and stops
// routing, but keeps its key: only that key can register it again.
func (s *Store) ReapIdle(cutoff time.Time, active map[string]bool) ([]string, error) {
	s.liveMu.Lock()
	defer s.liveMu.Unlock()

	var reaped []string
	now := time.Now().UTC()
	err := s.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(tunnelsBucket)
		updates := map[string][]byte{}
		if err := b.ForEach(func(k, v []byte) error {
			var r TunnelRecord
			if err := json.Unmarshal(v, &r); err != nil {
				return err
			}
			if r.Banned || r.Expired || active[r.Slug] {
				return nil
			}
			last := r.LastSeenAt
			if last.IsZero() {
				last = r.CreatedAt
			}
			if last.Before(cutoff) {
				r.Expired = true
				r.ExpiredAt = now
				buf, err := json.Marshal(&r)
				if err != nil {
					return err
				}
				updates[string(k)] = buf
				reaped = append(reaped, r.Slug)
			}
			return nil
		}); err != nil {
			return err
		}
		for k, buf := range updates {
			if err := b.Put([]byte(k), buf); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.liveTunnels -= len(reaped)
	return reaped, nil
}
