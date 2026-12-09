package limits

import (
	"sync"
	"time"
)

// SlidingWindowLimiter enforces a maximum number of events per key within a
// rolling window (e.g. registrations per IP per hour).
type SlidingWindowLimiter struct {
	limit  int
	window time.Duration
	nowFn  func() time.Time

	mu      sync.Mutex
	entries map[string][]time.Time
	ops     int
}

// NewSlidingWindowLimiter creates a limiter allowing up to limit events per
// key in each rolling window. A limit <= 0 disables rate limiting.
func NewSlidingWindowLimiter(limit int, window time.Duration) *SlidingWindowLimiter {
	return &SlidingWindowLimiter{
		limit:   limit,
		window:  window,
		nowFn:   time.Now,
		entries: make(map[string][]time.Time),
	}
}

// Allow reports whether key is allowed to perform an action now. When rejected,
// retryAfter indicates how long until the oldest event falls out of the window.
func (l *SlidingWindowLimiter) Allow(key string) (allowed bool, retryAfter time.Duration) {
	if l == nil || l.limit <= 0 {
		return true, 0
	}

	now := l.nowFn()
	cutoff := now.Add(-l.window)

	l.mu.Lock()
	defer l.mu.Unlock()

	l.ops++
	if l.ops%256 == 0 {
		l.pruneLocked(cutoff)
	}

	times := l.entries[key]
	kept := times[:0]
	for _, ts := range times {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}

	if len(kept) >= l.limit {
		l.entries[key] = kept
		wait := kept[0].Add(l.window).Sub(now)
		if wait < time.Second {
			wait = time.Second
		}
		return false, wait
	}

	kept = append(kept, now)
	l.entries[key] = kept
	return true, 0
}

func (l *SlidingWindowLimiter) pruneLocked(cutoff time.Time) {
	for key, times := range l.entries {
		kept := times[:0]
		for _, ts := range times {
			if ts.After(cutoff) {
				kept = append(kept, ts)
			}
		}
		if len(kept) == 0 {
			delete(l.entries, key)
		} else {
			l.entries[key] = kept
		}
	}
}
