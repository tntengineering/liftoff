//go:build linux || darwin || freebsd || openbsd || netbsd || dragonfly

package offboard

import (
	"os"
	"syscall"
	"unsafe"
)

func terminal(file *os.File) bool {
	size := [4]uint16{}
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, file.Fd(), syscall.TIOCGWINSZ, uintptr(unsafe.Pointer(&size)))
	return errno == 0
}
