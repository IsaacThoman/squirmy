// Package adaptertest is a stand-in adapter process for tests. A test binary becomes
// the adapter when it is run again with the helper environment set, the same way the
// supervisor tests stand in for Node.
package adaptertest

import (
	"bufio"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Modes the fake adapter can run in.
const (
	ModeOK       = "ok"       // listens, and exits when stdin closes
	ModeExit     = "exit"     // prints a reason and exits before listening
	ModeCrash    = "crash"    // listens, then exits shortly after it was first asked
	ModeStubborn = "stubborn" // listens, and ignores stdin and the terminate signal
	ModeSilent   = "silent"   // never listens
)

const (
	helperEnv = "SQUIRMY_FAKE_ADAPTER"
	modeEnv   = "SQUIRMY_FAKE_ADAPTER_MODE"
	pidDirEnv = "SQUIRMY_FAKE_ADAPTER_PIDS"
)

// ExitReason is what ModeExit prints before it exits.
const ExitReason = "fake adapter: the folder does not exist"

// HelperTestName is the test each package using the fake must define, calling
// RunIfHelper.
const HelperTestName = "TestHelperFakeAdapter"

// Command returns a command that runs this test binary as the fake adapter. Every
// process it starts records its PID as a file name in pidDir.
func Command(mode, pidDir string) *exec.Cmd {
	exe, err := os.Executable()
	if err != nil {
		panic(err)
	}
	cmd := exec.Command(exe, "-test.run=^"+HelperTestName+"$")
	cmd.Env = append(os.Environ(),
		helperEnv+"=1",
		modeEnv+"="+mode,
		pidDirEnv+"="+pidDir,
		"GORACE=atexit_sleep_ms=0",
	)
	return cmd
}

// PIDs returns the PID of every fake adapter started with pidDir.
func PIDs(pidDir string) []int {
	entries, _ := os.ReadDir(pidDir)
	var out []int
	for _, e := range entries {
		if pid, err := strconv.Atoi(e.Name()); err == nil {
			out = append(out, pid)
		}
	}
	return out
}

var secretPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

// RunIfHelper runs the fake adapter and never returns, when this process was started
// by Command. Otherwise it does nothing.
func RunIfHelper() {
	if os.Getenv(helperEnv) != "1" {
		return
	}
	fail := func(format string, args ...any) {
		fmt.Fprintf(os.Stderr, "fake adapter: "+format+"\n", args...)
		os.Exit(2)
	}
	secret := os.Getenv("SQUIRMY_ADAPTER_SECRET")
	port, err := strconv.Atoi(os.Getenv("PORT"))
	switch {
	case err != nil || port < 1:
		fail("PORT is %q", os.Getenv("PORT"))
	case os.Getenv("HOST") != "127.0.0.1":
		fail("HOST is %q", os.Getenv("HOST"))
	case !secretPattern.MatchString(secret):
		fail("SQUIRMY_ADAPTER_SECRET is not 32 bytes of hex")
	case os.Getenv("SQUIRMY_ADAPTER_MANAGED") != "1":
		fail("SQUIRMY_ADAPTER_MANAGED is not 1")
	case os.Getenv("NODE_ENV") != "production":
		fail("NODE_ENV is %q", os.Getenv("NODE_ENV"))
	}
	if dir := os.Getenv(pidDirEnv); dir != "" {
		_ = os.WriteFile(filepath.Join(dir, strconv.Itoa(os.Getpid())), nil, 0o600)
	}
	// A real adapter must not print its secret. This one does, so the tests can
	// check that the tray keeps it out of the logs anyway.
	fmt.Printf("fake adapter starting with %s\n", secret)

	mode := os.Getenv(modeEnv)
	switch mode {
	case ModeExit:
		fmt.Fprintln(os.Stderr, ExitReason)
		os.Exit(1)
	case ModeSilent:
		waitForStdin()
		os.Exit(0)
	}

	var crash sync.Once
	mux := http.NewServeMux()
	mux.HandleFunc("/capabilities", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+secret {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"protocol":1,"name":"Fake","coverage":"best_effort","kinds":["recording"]}`))
		if mode == ModeCrash {
			crash.Do(func() {
				go func() {
					time.Sleep(150 * time.Millisecond)
					fmt.Fprintln(os.Stderr, "fake adapter: crashing")
					os.Exit(3)
				}()
			})
		}
	})
	srv := &http.Server{Addr: "127.0.0.1:" + strconv.Itoa(port), Handler: mux}
	go func() {
		if err := srv.ListenAndServe(); err != nil {
			fail("listen: %v", err)
		}
	}()

	if mode == ModeStubborn {
		signal.Ignore(syscall.SIGTERM)
		select {}
	}
	waitForStdin()
	fmt.Println("fake adapter: clean shutdown")
	os.Exit(0)
}

// waitForStdin returns on a "shutdown" line or when stdin closes.
func waitForStdin() {
	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		if strings.TrimSpace(scanner.Text()) == "shutdown" {
			return
		}
	}
}
