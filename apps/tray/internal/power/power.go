package power

import (
	"context"
	"sync"
	"time"
)

// WakeWatcher detects host sleep/wake transitions by comparing wall-clock jumps
// against periodic ticks, calling onWake when the host resumes from sleep.
type WakeWatcher struct {
	interval  time.Duration
	threshold time.Duration
	onWake    func()
	cancel    context.CancelFunc
	mu        sync.Mutex
}

// NewWakeWatcher creates a sleep/wake detector.
func NewWakeWatcher(onWake func()) *WakeWatcher {
	return &WakeWatcher{
		interval:  2 * time.Second,
		threshold: 10 * time.Second,
		onWake:    onWake,
	}
}

// Start begins watching for clock jumps in the background.
func (w *WakeWatcher) Start(ctx context.Context) {
	w.mu.Lock()
	if w.cancel != nil {
		w.mu.Unlock()
		return
	}
	subCtx, cancel := context.WithCancel(ctx)
	w.cancel = cancel
	w.mu.Unlock()

	go func() {
		ticker := time.NewTicker(w.interval)
		defer ticker.Stop()

		// Strip monotonic clock reading using .Round(0) so time.Since-like
		// comparison measures wall clock jump across system sleep.
		lastWall := time.Now().Round(0)
		for {
			select {
			case <-subCtx.Done():
				return
			case now := <-ticker.C:
				wall := now.Round(0)
				delta := wall.Sub(lastWall)
				lastWall = wall
				if delta > w.interval+w.threshold {
					if w.onWake != nil {
						w.onWake()
					}
				}
			}
		}
	}()
}

// Stop terminates the wake watcher goroutine.
func (w *WakeWatcher) Stop() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.cancel != nil {
		w.cancel()
		w.cancel = nil
	}
}
