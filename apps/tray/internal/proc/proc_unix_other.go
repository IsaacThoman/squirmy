//go:build !windows && !linux

package proc

import "syscall"

func setPlatformSysProcAttr(_ *syscall.SysProcAttr) {}
