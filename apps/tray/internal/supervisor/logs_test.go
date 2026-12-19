package supervisor

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestLogStoreRingBufferWrapAroundAndOrder(t *testing.T) {
	t.Run("capacity one", func(t *testing.T) {
		ls := NewLogStore("", 1)
		defer ls.Close()

		if got := ls.List("all", 0); got == nil || len(got) != 0 {
			t.Fatalf("empty List = %#v, want non-nil empty slice", got)
		}
		for i := 1; i <= 5; i++ {
			ls.Append("tray", fmt.Sprintf("msg-%d", i))
		}
		got := ls.List("all", 0)
		if len(got) != 1 || got[0].Seq != 5 || got[0].Message != "msg-5" {
			t.Fatalf("capacity=1 List = %+v, want single seq=5 msg-5", got)
		}
	})

	t.Run("partial, full, and multiple wrap-arounds", func(t *testing.T) {
		ls := NewLogStore("", 5)
		defer ls.Close()

		assertSeqs := func(name string, got []LogEntry, want []uint64) {
			t.Helper()
			if len(got) != len(want) {
				t.Fatalf("%s: len=%d, want %d (got=%+v)", name, len(got), len(want), got)
			}
			for i, w := range want {
				if got[i].Seq != w || got[i].Message != fmt.Sprintf("line-%d", w) {
					t.Fatalf("%s[%d] = {Seq:%d Message:%q}, want seq=%d", name, i, got[i].Seq, got[i].Message, w)
				}
			}
		}

		// Partial fill (3 of 5).
		for i := 1; i <= 3; i++ {
			ls.Append("server", fmt.Sprintf("line-%d", i))
		}
		assertSeqs("partial all", ls.List("all", 0), []uint64{1, 2, 3})
		assertSeqs("partial limit 2", ls.List("", 2), []uint64{2, 3})
		assertSeqs("partial limit > count", ls.List("all", 10), []uint64{1, 2, 3})

		// Exact fill (5 of 5).
		for i := 4; i <= 5; i++ {
			ls.Append("server", fmt.Sprintf("line-%d", i))
		}
		assertSeqs("exact all", ls.List("all", 0), []uint64{1, 2, 3, 4, 5})
		assertSeqs("exact limit 3", ls.List("all", 3), []uint64{3, 4, 5})

		// Wrap once (head=2, entries span end->start).
		for i := 6; i <= 7; i++ {
			ls.Append("server", fmt.Sprintf("line-%d", i))
		}
		assertSeqs("wrapped all", ls.List("all", 0), []uint64{3, 4, 5, 6, 7})
		assertSeqs("wrapped limit 1", ls.List("all", 1), []uint64{7})
		assertSeqs("wrapped limit 2", ls.List("all", 2), []uint64{6, 7})
		assertSeqs("wrapped limit 3 (crosses wrap)", ls.List("all", 3), []uint64{5, 6, 7})
		assertSeqs("wrapped limit 4 (crosses wrap)", ls.List("all", 4), []uint64{4, 5, 6, 7})

		// Multiple full wraps (23 total).
		for i := 8; i <= 23; i++ {
			ls.Append("server", fmt.Sprintf("line-%d", i))
		}
		assertSeqs("multi-wrap all", ls.List("all", 0), []uint64{19, 20, 21, 22, 23})
		assertSeqs("multi-wrap limit 2", ls.List("all", 2), []uint64{22, 23})
	})
}

func TestLogStoreSourceFilterAndLimitAfterWrap(t *testing.T) {
	ls := NewLogStore("", 6)
	defer ls.Close()

	sources := []string{"tray", "server", "relay"}
	for i := 0; i < 15; i++ {
		ls.Append(sources[i%len(sources)], fmt.Sprintf("entry-%d", i+1))
	}
	// Remaining 6 entries are seqs 10..15:
	// 10=tray, 11=server, 12=relay, 13=tray, 14=server, 15=relay.
	got := ls.List("server", 0)
	if len(got) != 2 || got[0].Seq != 11 || got[1].Seq != 14 {
		t.Fatalf("filtered server entries = %+v, want seqs [11, 14]", got)
	}
	gotLim := ls.List("SERVER", 1)
	if len(gotLim) != 1 || gotLim[0].Seq != 14 {
		t.Fatalf("filtered SERVER limit 1 = %+v, want seq [14]", gotLim)
	}
	gotNone := ls.List("postgres", 0)
	if gotNone == nil || len(gotNone) != 0 {
		t.Fatalf("filtered postgres = %#v, want non-nil empty slice", gotNone)
	}
}

func TestLogStoreBufferedFileWriterAndFlush(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "squirmy-tray.log")

	ls := NewLogStore(dir, 32)
	ls.Append("tray", "buffered-line-1")
	ls.Flush()

	data, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatalf("read log file after Flush: %v", err)
	}
	if !strings.Contains(string(data), "[tray] buffered-line-1\n") {
		t.Fatalf("missing flushed line in %q", string(data))
	}

	// Error lines flush immediately.
	ls.Append("relay", "ERROR: immediate-flush-marker")
	data, err = os.ReadFile(logPath)
	if err != nil {
		t.Fatalf("read log file after error line: %v", err)
	}
	if !strings.Contains(string(data), "[relay] ERROR: immediate-flush-marker\n") {
		t.Fatalf("error line was not flushed immediately: %q", string(data))
	}

	// Timer flush writes normal buffered lines without explicit Flush().
	ls.Append("server", "timer-flushed-line")
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		data, _ = os.ReadFile(logPath)
		if strings.Contains(string(data), "[server] timer-flushed-line\n") {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !strings.Contains(string(data), "[server] timer-flushed-line\n") {
		t.Fatalf("timer flush did not persist line within 2s: %q", string(data))
	}

	// High-water write (>16 KiB) flushes through bufio.Writer automatically.
	bigMsg := strings.Repeat("x", 1024)
	for i := 0; i < 20; i++ {
		ls.Append("server", fmt.Sprintf("burst-%02d-%s", i, bigMsg))
	}
	data, err = os.ReadFile(logPath)
	if err != nil {
		t.Fatalf("read log file after burst: %v", err)
	}
	if !strings.Contains(string(data), "burst-00-") {
		t.Fatalf("expected high-water burst to flush to disk")
	}

	// Close flushes remaining buffered bytes cleanly.
	ls.Append("tray", "final-close-line")
	ls.Close()
	data, err = os.ReadFile(logPath)
	if err != nil {
		t.Fatalf("read log file after Close: %v", err)
	}
	if !strings.Contains(string(data), "[tray] final-close-line\n") {
		t.Fatalf("Close did not flush final line")
	}
}

func TestLogStoreConcurrentAppendAndList(t *testing.T) {
	ls := NewLogStore(t.TempDir(), 50)
	defer ls.Close()

	sub := ls.Subscribe()
	defer ls.Unsubscribe(sub)

	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 100; i++ {
				ls.Append("server", fmt.Sprintf("g%d-%d", id, i))
				if i%10 == 0 {
					got := ls.List("all", 25)
					for j := 1; j < len(got); j++ {
						if got[j].Seq <= got[j-1].Seq {
							t.Errorf("non-monotonic seq: %d <= %d", got[j].Seq, got[j-1].Seq)
						}
					}
				}
			}
		}(g)
	}
	wg.Wait()

	got := ls.List("all", 0)
	if len(got) != 50 {
		t.Fatalf("len(List) = %d, want 50", len(got))
	}
	if got[len(got)-1].Seq != 400 || got[0].Seq != 351 {
		t.Fatalf("unexpected seq range [%d..%d], want [351..400]", got[0].Seq, got[len(got)-1].Seq)
	}
}
