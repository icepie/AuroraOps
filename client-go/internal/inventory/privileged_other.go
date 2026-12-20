//go:build !linux

package inventory

import "errors"

func CollectPrivilegedMemory() error {
	return errors.New("system memory collection is supported only on Linux")
}
