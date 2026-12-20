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
// administrative permissions (BUILTIN\Administrators or BUILTIN\Power Users,
// matching PostgreSQL's pgwin32_is_admin) and, if so, attaches a restricted
// primary token to cmd with the current user's SID added to TokenDefaultDacl
// so postgres.exe starts cleanly and its kernel objects remain accessible.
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

// currentProcessIsAdmin mirrors PostgreSQL's pgwin32_is_admin() check:
// BUILTIN\Administrators or BUILTIN\Power Users enabled in the effective token.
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

	return false, nil
}

func createRestrictedAdminToken() (windows.Token, error) {
	var procToken windows.Token
	err := windows.OpenProcessToken(
		windows.CurrentProcess(),
		windows.TOKEN_DUPLICATE|windows.TOKEN_ASSIGN_PRIMARY|windows.TOKEN_QUERY|windows.TOKEN_ADJUST_DEFAULT,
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

	if err := addUserToTokenDacl(restricted); err != nil {
		_ = restricted.Close()
		return 0, fmt.Errorf("add user to restricted token default DACL: %w", err)
	}
	return restricted, nil
}

type tokenDefaultDacl struct {
	DefaultDacl *windows.ACL
}

// addUserToTokenDacl mirrors PostgreSQL's AddUserToTokenDacl(): an elevated
// token's default DACL often grants access only to BUILTIN\Administrators and
// SYSTEM. Once Administrators is disabled on the restricted token, granting
// GENERIC_ALL to the token's user SID ensures postgres.exe and its child
// processes can open kernel objects, pipes, and shared memory they create.
func addUserToTokenDacl(token windows.Token) error {
	tokenUser, err := token.GetTokenUser()
	if err != nil {
		return fmt.Errorf("GetTokenUser: %w", err)
	}

	var needed uint32
	err = windows.GetTokenInformation(token, windows.TokenDefaultDacl, nil, 0, &needed)
	if err != nil && err != windows.ERROR_INSUFFICIENT_BUFFER {
		return fmt.Errorf("GetTokenInformation(TokenDefaultDacl) size: %w", err)
	}
	buf := make([]byte, needed)
	if err := windows.GetTokenInformation(token, windows.TokenDefaultDacl, &buf[0], needed, &needed); err != nil {
		return fmt.Errorf("GetTokenInformation(TokenDefaultDacl): %w", err)
	}
	current := (*tokenDefaultDacl)(unsafe.Pointer(&buf[0]))

	entries := []windows.EXPLICIT_ACCESS{
		{
			AccessPermissions: windows.GENERIC_ALL,
			AccessMode:        windows.GRANT_ACCESS,
			Inheritance:       windows.NO_INHERITANCE,
			Trustee: windows.TRUSTEE{
				TrusteeForm:  windows.TRUSTEE_IS_SID,
				TrusteeType:  windows.TRUSTEE_IS_USER,
				TrusteeValue: windows.TrusteeValueFromSID(tokenUser.User.Sid),
			},
		},
	}
	newACL, err := windows.ACLFromEntries(entries, current.DefaultDacl)
	if err != nil {
		return fmt.Errorf("ACLFromEntries: %w", err)
	}

	updated := tokenDefaultDacl{DefaultDacl: newACL}
	if err := windows.SetTokenInformation(
		token,
		windows.TokenDefaultDacl,
		(*byte)(unsafe.Pointer(&updated)),
		uint32(unsafe.Sizeof(updated)),
	); err != nil {
		return fmt.Errorf("SetTokenInformation(TokenDefaultDacl): %w", err)
	}
	goruntime.KeepAlive(newACL)
	goruntime.KeepAlive(buf)
	goruntime.KeepAlive(tokenUser)
	return nil
}
