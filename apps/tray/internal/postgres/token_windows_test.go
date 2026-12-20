//go:build windows

package postgres

import (
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestCurrentProcessIsAdminAndRestrictedTokenDacl(t *testing.T) {
	isAdmin, err := currentProcessIsAdmin()
	if err != nil {
		t.Fatalf("currentProcessIsAdmin() error: %v", err)
	}
	if !isAdmin {
		t.Skip("not running with administrative token")
	}

	tok, err := createRestrictedAdminToken()
	if err != nil {
		t.Fatalf("createRestrictedAdminToken() error: %v", err)
	}
	defer tok.Close()

	// Verify the restricted token still has a readable TokenDefaultDacl after
	// addUserToTokenDacl updated it.
	var needed uint32
	err = windows.GetTokenInformation(tok, windows.TokenDefaultDacl, nil, 0, &needed)
	if err != nil && err != windows.ERROR_INSUFFICIENT_BUFFER {
		t.Fatalf("GetTokenInformation(TokenDefaultDacl) size error: %v", err)
	}
	buf := make([]byte, needed)
	if err := windows.GetTokenInformation(tok, windows.TokenDefaultDacl, &buf[0], needed, &needed); err != nil {
		t.Fatalf("GetTokenInformation(TokenDefaultDacl) error: %v", err)
	}
	dacl := (*tokenDefaultDacl)(unsafe.Pointer(&buf[0]))
	if dacl.DefaultDacl == nil {
		t.Fatalf("expected non-nil DefaultDacl on restricted token")
	}
}
