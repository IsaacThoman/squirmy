//go:build windows

package postgres

import (
	"fmt"
	"os/exec"
	goruntime "runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const disableMaxPrivilege = 0x1 // DISABLE_MAX_PRIVILEGE

var (
	modadvapi32               = windows.NewLazySystemDLL("advapi32.dll")
	procCreateRestrictedToken = modadvapi32.NewProc("CreateRestrictedToken")
)

// configureRestrictedToken detects whether the current process holds Windows
// administrative permissions (BUILTIN\Administrators, BUILTIN\Power Users, or
// an elevated UAC token) and, if so, attaches a restricted primary token to
// cmd matching PostgreSQL's pgwin32_is_admin / CreateRestrictedProcess pattern
// so postgres.exe does not refuse to run.
//
// Callers must invoke the returned cleanup function after cmd.Start returns
// (or on error before starting) to close the token handle.
func configureRestrictedToken(cmd *exec.Cmd, logger Logger) (func(), error) {
	needsDrop, err := currentProcessIsAdmin()
	if err != nil {
		return func() {}, fmt.Errorf("check administrative token: %w", err)
	}
	if !needsDrop {
		return func() {}, nil
	}

	restricted, err := createRestrictedAdminToken()
	if err != nil {
		return func() {}, fmt.Errorf("create restricted token for postgres: %w", err)
	}

	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Token = syscall.Token(restricted)
	if logger != nil {
		logger("elevated process detected; launching embedded postgres with a restricted Windows token")
	}

	cleanup := func() {
		_ = restricted.Close()
	}
	return cleanup, nil
}

func currentProcessIsAdmin() (bool, error) {
	adminSID, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return false, fmt.Errorf("create Administrators SID: %w", err)
	}
	// Passing Token(0) (NULL) makes CheckTokenMembership inspect the effective
	// token of the calling thread/process, matching PostgreSQL's pgwin32_is_admin.
	isAdmin, err := windows.Token(0).IsMember(adminSID)
	if err != nil {
		return false, fmt.Errorf("check Administrators membership: %w", err)
	}
	if isAdmin {
		return true, nil
	}

	if powerUsersSID, err := windows.CreateWellKnownSid(windows.WinBuiltinPowerUsersSid); err == nil {
		if isPowerUser, err := windows.Token(0).IsMember(powerUsersSID); err == nil && isPowerUser {
			return true, nil
		}
	}

	if windows.GetCurrentProcessToken().IsElevated() {
		return true, nil
	}
	return false, nil
}

func createRestrictedAdminToken() (windows.Token, error) {
	var procToken windows.Token
	err := windows.OpenProcessToken(
		windows.CurrentProcess(),
		windows.TOKEN_DUPLICATE|windows.TOKEN_ASSIGN_PRIMARY|windows.TOKEN_QUERY,
		&procToken,
	)
	if err != nil {
		return 0, fmt.Errorf("OpenProcessToken: %w", err)
	}
	defer procToken.Close()

	adminSID, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return 0, fmt.Errorf("create Administrators SID: %w", err)
	}
	sidsToDisable := []windows.SIDAndAttributes{
		{Sid: adminSID},
	}
	var powerUsersSID *windows.SID
	if sid, err := windows.CreateWellKnownSid(windows.WinBuiltinPowerUsersSid); err == nil {
		powerUsersSID = sid
		sidsToDisable = append(sidsToDisable, windows.SIDAndAttributes{Sid: powerUsersSID})
	}

	var restricted windows.Token
	r1, _, e1 := procCreateRestrictedToken.Call(
		uintptr(procToken),
		uintptr(disableMaxPrivilege),
		uintptr(len(sidsToDisable)),
		uintptr(unsafe.Pointer(&sidsToDisable[0])),
		0,
		0,
		0,
		0,
		uintptr(unsafe.Pointer(&restricted)),
	)
	goruntime.KeepAlive(sidsToDisable)
	goruntime.KeepAlive(adminSID)
	goruntime.KeepAlive(powerUsersSID)
	if r1 == 0 {
		if e1 != nil && e1 != syscall.Errno(0) {
			return 0, fmt.Errorf("CreateRestrictedToken: %w", e1)
		}
		return 0, fmt.Errorf("CreateRestrictedToken failed")
	}
	return restricted, nil
}
