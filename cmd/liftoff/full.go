//go:build liftoff_bundle && unix

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

func init() {
	executable, err := os.Executable()
	if err == nil {
		executable, err = filepath.EvalSymlinks(executable)
	}
	if err == nil {
		root := filepath.Join(filepath.Dir(executable), "..", "engine")
		node := filepath.Join(root, "bin", "node")
		args := []string{node, filepath.Join(root, "launch.mjs"), "go", releaseVersion}
		err = syscall.Exec(node, append(args, os.Args[1:]...), os.Environ())
	}
	fmt.Fprintln(os.Stderr, "Cannot start the bundled engine. Reinstall the full LiftOff archive.", err)
	os.Exit(1)
}
