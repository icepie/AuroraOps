//go:build !unix

package main

import "os"

func openReadOnly(path string) (*os.File, error) { return os.Open(path) }
