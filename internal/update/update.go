// Package update checks GitHub for a newer Voxely release and hands an update
// request to the root helper on the server.
//
// Voxely itself runs unprivileged and cannot replace its own binary. To
// update, it writes a request file into its state directory; the systemd
// path unit voxely-updater.path notices it and starts voxely-updater.service
// (root), which runs /usr/local/sbin/voxely-self-update. That script only
// installs the latest official GitHub release, only if it is newer than the
// installed one, verifies the checksums and uses voxely-update (health check
// and automatic rollback). So the request can say "update now", but never
// which file gets installed. The script reports progress in a status file.
package update

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	checkEvery  = 6 * time.Hour
	minInterval = 30 * time.Second // between manual checks
)

// HelperUnit is installed by deploy/setup-server.sh; without it the panel can
// only show that an update is available.
var HelperUnit = "/etc/systemd/system/voxely-updater.path"

var tagRE = regexp.MustCompile(`^v(\d+)\.(\d+)\.(\d+)$`)

type Info struct {
	Current     string     `json:"current"`
	Latest      string     `json:"latest,omitempty"`
	Available   bool       `json:"available"`
	ReleaseURL  string     `json:"releaseUrl,omitempty"`
	PublishedAt *time.Time `json:"publishedAt,omitempty"`
	CheckedAt   *time.Time `json:"checkedAt,omitempty"`
	Error       string     `json:"error,omitempty"`
	Helper      bool       `json:"helper"` // root helper installed: update can be started here
	Status      *Status    `json:"status,omitempty"`
}

// Status is written by the helper script (and by Request for "requested").
type Status struct {
	State   string    `json:"state"` // requested, running, done, failed
	From    string    `json:"from,omitempty"`
	To      string    `json:"to,omitempty"`
	Step    string    `json:"step,omitempty"`
	Message string    `json:"message,omitempty"`
	By      string    `json:"by,omitempty"`
	At      time.Time `json:"at"`
}

type Checker struct {
	repo    string
	current string
	dir     string // request/status directory
	client  *http.Client

	mu        sync.Mutex
	latest    string
	url       string
	published *time.Time
	checkedAt *time.Time
	lastTry   time.Time
	err       string
}

// New: repo like "strkev/voxely", current = this binary's version, dir =
// directory shared with the helper (e.g. /var/lib/voxely/update).
func New(repo, current, dir string) *Checker {
	return &Checker{repo: repo, current: current, dir: dir, client: &http.Client{Timeout: 15 * time.Second}}
}

func (c *Checker) Run(ctx context.Context) {
	_ = c.Check(ctx, true)
	t := time.NewTicker(checkEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			_ = c.Check(ctx, true)
		}
	}
}

var ErrTooSoon = errors.New("checked a moment ago")

// Check asks GitHub for the latest release. Manual checks (force=false) are
// limited to one per 30 seconds.
func (c *Checker) Check(ctx context.Context, force bool) error {
	c.mu.Lock()
	if !force && time.Since(c.lastTry) < minInterval {
		c.mu.Unlock()
		return ErrTooSoon
	}
	c.lastTry = time.Now()
	c.mu.Unlock()

	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.github.com/repos/"+c.repo+"/releases/latest", nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "voxely-update-check")
	resp, err := c.client.Do(req)
	if err == nil && resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		err = fmt.Errorf("GitHub answered %s", resp.Status)
	}
	var rel struct {
		TagName     string    `json:"tag_name"`
		HTMLURL     string    `json:"html_url"`
		PublishedAt time.Time `json:"published_at"`
	}
	if err == nil {
		err = json.NewDecoder(resp.Body).Decode(&rel)
		resp.Body.Close()
		if err == nil && !tagRE.MatchString(rel.TagName) {
			err = fmt.Errorf("unexpected release tag %q", rel.TagName)
		}
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	if err != nil {
		c.err = err.Error()
		slog.Warn("update check", "err", err)
		return err
	}
	c.err = ""
	c.latest, c.url, c.checkedAt = rel.TagName, rel.HTMLURL, &now
	pub := rel.PublishedAt
	c.published = &pub
	return nil
}

func (c *Checker) Info() Info {
	c.mu.Lock()
	info := Info{
		Current: c.current, Latest: c.latest, ReleaseURL: c.url,
		PublishedAt: c.published, CheckedAt: c.checkedAt, Error: c.err,
	}
	c.mu.Unlock()
	info.Available = Newer(info.Latest, info.Current)
	_, err := os.Stat(HelperUnit)
	info.Helper = err == nil
	info.Status = c.readStatus()
	return info
}

// Request asks the helper to install `version`, which must be the latest
// release and newer than the running one.
func (c *Checker) Request(version, by string) error {
	info := c.Info()
	switch {
	case !info.Helper:
		return errors.New("the update helper is not installed on the server")
	case version != info.Latest || !info.Available:
		return errors.New("no newer release to install")
	case info.Status != nil && (info.Status.State == "requested" || info.Status.State == "running") &&
		time.Since(info.Status.At) < 15*time.Minute:
		return errors.New("an update is already running")
	}
	if err := os.MkdirAll(c.dir, 0o755); err != nil {
		return err
	}
	st := Status{State: "requested", From: c.current, To: version, By: by, At: time.Now()}
	if err := writeJSON(filepath.Join(c.dir, "status"), st); err != nil {
		return err
	}
	// The path unit fires on this file; it only carries the expected version.
	return writeJSON(filepath.Join(c.dir, "request"), map[string]string{"version": version, "by": by})
}

func (c *Checker) readStatus() *Status {
	b, err := os.ReadFile(filepath.Join(c.dir, "status"))
	if err != nil {
		return nil
	}
	var st Status
	if json.Unmarshal(b, &st) != nil || st.State == "" {
		return nil
	}
	return &st
}

func writeJSON(path string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// Newer reports whether release tag a (vX.Y.Z) is newer than b. A build
// without a release version ("dev") is never offered an update.
func Newer(a, b string) bool {
	pa, oka := parse(a)
	pb, okb := parse(b)
	if !oka || !okb {
		return false
	}
	for i := range 3 {
		if pa[i] != pb[i] {
			return pa[i] > pb[i]
		}
	}
	return false
}

func parse(v string) ([3]int, bool) {
	m := tagRE.FindStringSubmatch(strings.TrimSpace(v))
	if m == nil {
		return [3]int{}, false
	}
	var p [3]int
	for i := range 3 {
		p[i], _ = strconv.Atoi(m[i+1])
	}
	return p, true
}
