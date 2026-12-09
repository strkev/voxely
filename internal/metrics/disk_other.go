//go:build !linux

package metrics

// diskUsage is only implemented for Linux (the production platform).
func diskUsage(string) (total, free uint64, ok bool) { return 0, 0, false }
