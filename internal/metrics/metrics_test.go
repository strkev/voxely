package metrics

import (
	"os"
	"path/filepath"
	"testing"
)

func writeProc(t *testing.T, files map[string]string) {
	t.Helper()
	dir := t.TempDir()
	for name, content := range files {
		p := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	old := procRoot
	procRoot = dir
	t.Cleanup(func() { procRoot = old })
}

func TestProcReaders(t *testing.T) {
	writeProc(t, map[string]string{
		"stat": "cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3 4 5 6 7 8 9 10\n",
		"meminfo": "MemTotal:        2000000 kB\nMemFree:          100000 kB\nMemAvailable:     500000 kB\n" +
			"SwapTotal:        1000 kB\nSwapFree:          400 kB\n",
		"net/dev": "Inter-|   Receive                                                |  Transmit\n" +
			" face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n" +
			"    lo: 999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0\n" +
			"  eth0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0\n" +
			"docker0: 5000 10 0 0 0 0 0 0 5000 20 0 0 0 0 0 0\n",
		"loadavg": "0.50 0.25 0.10 1/123 4567\n",
		"uptime":  "3600.50 7000.00\n",
	})

	cpu, ok := readCPU()
	if !ok || cpu.total != 1000 || cpu.idle != 850 {
		t.Fatalf("cpu = %+v %v, want total 1000 idle 850", cpu, ok)
	}
	m, ok := readMemInfo()
	if !ok || m.total != 2000000*1024 || m.available != 500000*1024 || m.swapTotal != 1000*1024 || m.swapFree != 400*1024 {
		t.Fatalf("meminfo = %+v %v", m, ok)
	}
	n, ok := readNet()
	if !ok || n.rx != 1000 || n.tx != 2000 {
		t.Fatalf("net = %+v %v, want only eth0 (1000/2000)", n, ok)
	}
	l, ok := readLoad()
	if !ok || l != [3]float64{0.5, 0.25, 0.1} {
		t.Fatalf("load = %v %v", l, ok)
	}
	up, ok := readUptime()
	if !ok || up != 3600.5 {
		t.Fatalf("uptime = %v %v", up, ok)
	}
}

func TestCPUStat(t *testing.T) {
	p := filepath.Join(t.TempDir(), "cpu.stat")
	if err := os.WriteFile(p, []byte("usage_usec 123456\nuser_usec 100000\nsystem_usec 23456\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if v, ok := readCPUStat(p); !ok || v != 123456 {
		t.Fatalf("usage_usec = %v %v", v, ok)
	}
}
