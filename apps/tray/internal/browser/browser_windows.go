//go:build windows

package browser

import (
	"fmt"
	"runtime"
	"syscall"

	"golang.org/x/sys/windows"
)

// shellExec delegates to Win32 ShellExecuteW with SW_SHOWNORMAL instead of
// spawning explorer.exe/rundll32.exe with HideWindow=true, so Explorer and
// browser windows open cleanly in the foreground without a console flash.
func shellExec(verbName, target string) error {
	verb, err := windows.UTF16PtrFromString(verbName)
	if err != nil {
		return err
	}
	file, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}

	// ShellExecuteW recommends a COM STA thread for Shell extensions.
	errCh := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()

		const sFalse = syscall.Errno(1)
		coErr := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED|windows.COINIT_DISABLE_OLE1DDE)
		if coErr == nil || coErr == sFalse {
			defer windows.CoUninitialize()
		}

		errCh <- windows.ShellExecute(0, verb, file, nil, nil, windows.SW_SHOWNORMAL)
	}()
	return <-errCh
}

func openURLPlatform(target string) error {
	if err := shellExec("open", target); err != nil {
		return fmt.Errorf("open url %s: %w", target, err)
	}
	return nil
}

func openFolderPlatform(dir string) error {
	// Use "explore" for validated directories so Windows Explorer always opens
	// the folder instead of resolving executables.
	if err := shellExec("explore", dir); err != nil {
		return fmt.Errorf("open folder %s: %w", dir, err)
	}
	return nil
}
