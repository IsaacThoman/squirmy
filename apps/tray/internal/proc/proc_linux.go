//go:build linux

package proc

import "syscall"

func setPlatformSysProcAttr(attr *syscall.SysProcAttr) {
	attr.Pdeathsig = syscall.SIGTERM
}
