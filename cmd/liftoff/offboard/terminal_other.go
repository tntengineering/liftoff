//go:build !linux && !darwin && !freebsd && !openbsd && !netbsd && !dragonfly && !windows

package offboard

import "os"

func terminal(*os.File) bool { return false }
