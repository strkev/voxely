// Package metrics samples the server load for the admin panel: CPU, memory,
// network, disk, the memory and CPU of the Voxely, LiveKit and PostgreSQL
// services (cgroup v2) and the realtime hub. Samples of the last hour are
// kept in memory; daily peaks go to the database (stats_daily).
//
// Everything is read from /proc and /sys/fs/cgroup, so it only works on
// Linux. Elsewhere (local development) the values are reported as missing.
package metrics

import (
	"bufio"
	"context"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/strkev/voxely/internal/realtime"
	"github.com/strkev/voxely/internal/store"
)

// procRoot is a variable so that tests can point the readers at fixtures.
var procRoot = "/proc"

const (
	interval   = 10 * time.Second
	keep       = 360 // one hour of samples
	persistInt = 5 * time.Minute
)

// Service is the load of one systemd service (from its cgroup).
type Service struct {
	Name     string   `json:"name"`
	Memory   uint64   `json:"memory"`        // bytes
	CPU      *float64 `json:"cpu,omitempty"` // percent of one core
	Running  bool     `json:"running"`
	Detected bool     `json:"detected"` // false = cgroup not readable
}

type Sample struct {
	At      time.Time `json:"at"`
	CPU     *float64  `json:"cpu"`     // percent of all cores
	MemUsed uint64    `json:"memUsed"` // bytes, without page cache
	NetRx   *float64  `json:"netRx"`   // bit/s
	NetTx   *float64  `json:"netTx"`   // bit/s
	Online  int       `json:"online"`  // users online
	InRooms int       `json:"inRooms"` // users in rooms
	Rooms   int       `json:"rooms"`   // rooms in use
}

type System struct {
	Available bool       `json:"available"` // false: no /proc (not Linux, or hidden by systemd)
	Cores     int        `json:"cores"`
	CPU       *float64   `json:"cpu"`
	Load      [3]float64 `json:"load"`
	MemTotal  uint64     `json:"memTotal"`
	MemUsed   uint64     `json:"memUsed"`
	SwapTotal uint64     `json:"swapTotal"`
	SwapUsed  uint64     `json:"swapUsed"`
	DiskTotal uint64     `json:"diskTotal"`
	DiskFree  uint64     `json:"diskFree"`
	NetRx     *float64   `json:"netRx"`
	NetTx     *float64   `json:"netTx"`
	Uptime    float64    `json:"uptime"` // seconds since boot
	Services  []Service  `json:"services"`
}

type Process struct {
	Version    string    `json:"version"`
	GoVersion  string    `json:"goVersion"`
	StartedAt  time.Time `json:"startedAt"`
	Goroutines int       `json:"goroutines"`
	HeapAlloc  uint64    `json:"heapAlloc"`
	Sys        uint64    `json:"sys"`
}

type Collector struct {
	hub        *realtime.Hub
	store      *store.Store
	version    string
	startedAt  time.Time
	livekitURL string

	mu      sync.Mutex
	samples []Sample
	system  System
	livekit bool
	peaks   store.DailyStats
	prevCPU cpuTimes
	prevNet netBytes
	prevSvc map[string]uint64 // usage_usec per service
	prevAt  time.Time
}

func New(hub *realtime.Hub, st *store.Store, version, livekitURL string) *Collector {
	return &Collector{
		hub: hub, store: st, version: version, startedAt: time.Now(),
		livekitURL: strings.TrimRight(livekitURL, "/"),
		prevSvc:    make(map[string]uint64),
	}
}

// Run samples every 10 seconds until ctx is cancelled.
func (c *Collector) Run(ctx context.Context) {
	tick := time.NewTicker(interval)
	defer tick.Stop()
	lastPersist := time.Now()
	c.sample(ctx)
	for {
		select {
		case <-ctx.Done():
			c.persist(context.WithoutCancel(ctx))
			return
		case <-tick.C:
			c.sample(ctx)
			if time.Since(lastPersist) >= persistInt {
				c.persist(ctx)
				lastPersist = time.Now()
			}
		}
	}
}

// Current returns the latest system values, the hour of samples and whether
// the LiveKit media server answers.
func (c *Collector) Current() (System, []Sample, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.system, append([]Sample(nil), c.samples...), c.livekit
}

func (c *Collector) Process() Process {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return Process{
		Version: c.version, GoVersion: runtime.Version(), StartedAt: c.startedAt,
		Goroutines: runtime.NumGoroutine(), HeapAlloc: ms.HeapAlloc, Sys: ms.Sys,
	}
}

func (c *Collector) sample(ctx context.Context) {
	now := time.Now()
	snap := c.hub.Snapshot()
	livekit := c.pingLiveKit(ctx)

	sys := System{Cores: runtime.NumCPU()}
	cpu, cpuOK := readCPU()
	mem, memOK := readMemInfo()
	net, netOK := readNet()
	sys.Available = cpuOK && memOK
	sys.Load, _ = readLoad()
	sys.Uptime, _ = readUptime()
	if memOK {
		sys.MemTotal, sys.MemUsed = mem.total, mem.total-mem.available
		sys.SwapTotal, sys.SwapUsed = mem.swapTotal, mem.swapTotal-mem.swapFree
	}
	if t, f, ok := diskUsage("/"); ok {
		sys.DiskTotal, sys.DiskFree = t, f
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	elapsed := now.Sub(c.prevAt).Seconds()
	if cpuOK && c.prevCPU.total > 0 && cpu.total > c.prevCPU.total {
		busy := float64((cpu.total-cpu.idle)-(c.prevCPU.total-c.prevCPU.idle)) / float64(cpu.total-c.prevCPU.total) * 100
		sys.CPU = &busy
	}
	if netOK && !c.prevAt.IsZero() && elapsed > 0 && net.rx >= c.prevNet.rx && net.tx >= c.prevNet.tx {
		rx := float64(net.rx-c.prevNet.rx) * 8 / elapsed
		tx := float64(net.tx-c.prevNet.tx) * 8 / elapsed
		sys.NetRx, sys.NetTx = &rx, &tx
	}
	sys.Services = c.services(elapsed)
	if cpuOK {
		c.prevCPU = cpu
	}
	if netOK {
		c.prevNet = net
	}
	c.prevAt = now
	c.system = sys
	c.livekit = livekit

	c.samples = append(c.samples, Sample{
		At: now, CPU: sys.CPU, MemUsed: sys.MemUsed, NetRx: sys.NetRx, NetTx: sys.NetTx,
		Online: snap.OnlineUsers, InRooms: snap.InRooms, Rooms: snap.Rooms,
	})
	if len(c.samples) > keep {
		c.samples = c.samples[len(c.samples)-keep:]
	}

	if c.peaks.Day != snap.Day {
		if c.peaks.Day != "" {
			// Flush yesterday's peaks before starting a new day.
			go c.flush(context.WithoutCancel(ctx), c.peaks)
		}
		c.peaks = store.DailyStats{Day: snap.Day}
	}
	c.peaks.ActiveUsers = max(c.peaks.ActiveUsers, snap.ActiveToday)
	c.peaks.PeakOnline = max(c.peaks.PeakOnline, snap.OnlineUsers)
	c.peaks.PeakInRooms = max(c.peaks.PeakInRooms, snap.InRooms)
	c.peaks.PeakRooms = max(c.peaks.PeakRooms, snap.Rooms)
}

func (c *Collector) persist(ctx context.Context) {
	c.mu.Lock()
	p := c.peaks
	c.mu.Unlock()
	if p.Day != "" {
		c.flush(ctx, p)
	}
}

func (c *Collector) flush(ctx context.Context, p store.DailyStats) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := c.store.RecordDailyStats(ctx, p); err != nil {
		slog.Warn("record daily stats", "err", err)
	}
}

var lkClient = &http.Client{Timeout: 2 * time.Second}

func (c *Collector) pingLiveKit(ctx context.Context) bool {
	if c.livekitURL == "" {
		return false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.livekitURL+"/", nil)
	if err != nil {
		return false
	}
	resp, err := lkClient.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode < 500
}

// ── systemd services (cgroup v2) ─────────────────────────────────────────────

var serviceGlobs = []struct{ name, glob string }{
	{"Voxely", "/sys/fs/cgroup/system.slice/voxely.service"},
	{"LiveKit", "/sys/fs/cgroup/system.slice/livekit.service"},
	{"PostgreSQL", "/sys/fs/cgroup/system.slice/system-postgresql.slice/postgresql@*.service"},
}

// services must be called with c.mu held.
func (c *Collector) services(elapsed float64) []Service {
	out := make([]Service, 0, len(serviceGlobs))
	for _, sg := range serviceGlobs {
		svc := Service{Name: sg.name}
		dirs, _ := filepath.Glob(sg.glob)
		var usage uint64
		for _, dir := range dirs {
			if m, ok := readUint(filepath.Join(dir, "memory.current")); ok {
				svc.Detected = true
				svc.Memory += m
				if procs, err := os.ReadFile(filepath.Join(dir, "cgroup.procs")); err == nil && len(strings.TrimSpace(string(procs))) > 0 {
					svc.Running = true
				}
			}
			if u, ok := readCPUStat(filepath.Join(dir, "cpu.stat")); ok {
				usage += u
			}
		}
		if prev, ok := c.prevSvc[sg.name]; ok && elapsed > 0 && usage >= prev && svc.Detected {
			pct := float64(usage-prev) / (elapsed * 1e6) * 100
			svc.CPU = &pct
		}
		if svc.Detected {
			c.prevSvc[sg.name] = usage
		}
		out = append(out, svc)
	}
	return out
}

// ── /proc readers ────────────────────────────────────────────────────────────

type cpuTimes struct{ total, idle uint64 }

func readCPU() (cpuTimes, bool) {
	f, err := os.Open(procRoot + "/stat")
	if err != nil {
		return cpuTimes{}, false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	if !sc.Scan() {
		return cpuTimes{}, false
	}
	fields := strings.Fields(sc.Text())
	if len(fields) < 5 || fields[0] != "cpu" {
		return cpuTimes{}, false
	}
	var t cpuTimes
	for i, v := range fields[1:] {
		n, _ := strconv.ParseUint(v, 10, 64)
		if i >= 8 { // guest time is already part of user time
			break
		}
		t.total += n
		if i == 3 || i == 4 { // idle, iowait
			t.idle += n
		}
	}
	return t, true
}

type memInfo struct{ total, available, swapTotal, swapFree uint64 }

func readMemInfo() (memInfo, bool) {
	f, err := os.Open(procRoot + "/meminfo")
	if err != nil {
		return memInfo{}, false
	}
	defer f.Close()
	var m memInfo
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		k, v, ok := strings.Cut(sc.Text(), ":")
		if !ok {
			continue
		}
		n, _ := strconv.ParseUint(strings.TrimSuffix(strings.TrimSpace(v), " kB"), 10, 64)
		switch k {
		case "MemTotal":
			m.total = n * 1024
		case "MemAvailable":
			m.available = n * 1024
		case "SwapTotal":
			m.swapTotal = n * 1024
		case "SwapFree":
			m.swapFree = n * 1024
		}
	}
	return m, m.total > 0
}

type netBytes struct{ rx, tx uint64 }

func readNet() (netBytes, bool) {
	f, err := os.Open(procRoot + "/net/dev")
	if err != nil {
		return netBytes{}, false
	}
	defer f.Close()
	var n netBytes
	sc := bufio.NewScanner(f)
	found := false
	for sc.Scan() {
		iface, rest, ok := strings.Cut(sc.Text(), ":")
		if !ok {
			continue
		}
		iface = strings.TrimSpace(iface)
		if iface == "lo" || strings.HasPrefix(iface, "docker") || strings.HasPrefix(iface, "veth") || strings.HasPrefix(iface, "br-") {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) < 9 {
			continue
		}
		rx, _ := strconv.ParseUint(fields[0], 10, 64)
		tx, _ := strconv.ParseUint(fields[8], 10, 64)
		n.rx += rx
		n.tx += tx
		found = true
	}
	return n, found
}

func readLoad() ([3]float64, bool) {
	var l [3]float64
	b, err := os.ReadFile(procRoot + "/loadavg")
	if err != nil {
		return l, false
	}
	f := strings.Fields(string(b))
	for i := 0; i < 3 && i < len(f); i++ {
		l[i], _ = strconv.ParseFloat(f[i], 64)
	}
	return l, true
}

func readUptime() (float64, bool) {
	b, err := os.ReadFile(procRoot + "/uptime")
	if err != nil {
		return 0, false
	}
	f := strings.Fields(string(b))
	if len(f) == 0 {
		return 0, false
	}
	v, err := strconv.ParseFloat(f[0], 64)
	return v, err == nil
}

func readUint(path string) (uint64, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	v, err := strconv.ParseUint(strings.TrimSpace(string(b)), 10, 64)
	return v, err == nil
}

func readCPUStat(path string) (uint64, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	for _, line := range strings.Split(string(b), "\n") {
		if v, ok := strings.CutPrefix(line, "usage_usec "); ok {
			n, err := strconv.ParseUint(strings.TrimSpace(v), 10, 64)
			return n, err == nil
		}
	}
	return 0, false
}
