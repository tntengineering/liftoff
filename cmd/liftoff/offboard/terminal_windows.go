package offboard

import (
	"os"
	"syscall"
)

func terminal(file *os.File) bool {
	return syscall.GetConsoleMode(syscall.Handle(file.Fd()), new(uint32)) == nil
}
