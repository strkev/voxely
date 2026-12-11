// Package clienterrors keeps the JavaScript errors browsers report, so the
// admin panel can show what goes wrong in the app without a third-party
// error tracker.
//
// Reports are anonymous (no account, no IP, no full user agent) and live only
// in memory: identical errors are merged with a counter, the list is bounded,
// and a restart empties it.
package clienterrors

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Limits per field and for the whole list.
const (
	MaxEntries    = 100
	maxMessageLen = 500
	maxStackLen   = 4000
	maxShortLen   = 80
)

// Report is what a browser sends.
type Report struct {
	Message string `json:"message"`
	Source  string `json:"source"`  // where it was caught: "window", "promise", "react", or a logger scope
	Stack   string `json:"stack"`   // optional
	Page    string `json:"page"`    // route pattern, e.g. /room/:id
	Browser string `json:"browser"` // coarse, e.g. "Chrome 131 · macOS"
}

// Entry is one distinct error with how often and when it was seen.
type Entry struct {
	ID        string    `json:"id"`
	Message   string    `json:"message"`
	Source    string    `json:"source"`
	Stack     string    `json:"stack,omitempty"`
	Pages     []string  `json:"pages"`
	Browsers  []string  `json:"browsers"`
	Count     int       `json:"count"`
	FirstSeen time.Time `json:"firstSeen"`
	LastSeen  time.Time `json:"lastSeen"`
}

// Store is a bounded, concurrency-safe set of entries.
type Store struct {
	mu      sync.Mutex
	entries map[string]*Entry
	now     func() time.Time
}

func New() *Store {
	return &Store{entries: map[string]*Entry{}, now: time.Now}
}

// Add records a report. It returns false if the report carries no message.
func (s *Store) Add(r Report) bool {
	msg := clean(r.Message, maxMessageLen)
	if msg == "" {
		return false
	}
	src := clean(r.Source, maxShortLen)
	stack := clean(r.Stack, maxStackLen)
	key := fingerprint(msg, src, stack)
	now := s.now()

	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.entries[key]
	if !ok {
		if len(s.entries) >= MaxEntries {
			s.evictOldest()
		}
		e = &Entry{ID: key, Message: msg, Source: src, Stack: stack, FirstSeen: now}
		s.entries[key] = e
	}
	e.Count++
	e.LastSeen = now
	e.Pages = addUnique(e.Pages, clean(r.Page, maxShortLen))
	e.Browsers = addUnique(e.Browsers, clean(r.Browser, maxShortLen))
	return true
}

// List returns all entries, most recently seen first.
func (s *Store) List() []Entry {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Entry, 0, len(s.entries))
	for _, e := range s.entries {
		c := *e
		c.Pages = slices.Clone(e.Pages)
		c.Browsers = slices.Clone(e.Browsers)
		out = append(out, c)
	}
	slices.SortFunc(out, func(a, b Entry) int { return b.LastSeen.Compare(a.LastSeen) })
	return out
}

// Clear removes all entries.
func (s *Store) Clear() {
	s.mu.Lock()
	defer s.mu.Unlock()
	clear(s.entries)
}

func (s *Store) evictOldest() {
	var oldest string
	var at time.Time
	for k, e := range s.entries {
		if oldest == "" || e.LastSeen.Before(at) {
			oldest, at = k, e.LastSeen
		}
	}
	delete(s.entries, oldest)
}

// fingerprint groups reports of the same error: message, source and the top
// stack frame (the rest of a stack varies with how the code was reached).
func fingerprint(msg, src, stack string) string {
	top, _, _ := strings.Cut(strings.TrimSpace(stack), "\n")
	h := sha256.Sum256([]byte(msg + "\x00" + src + "\x00" + strings.TrimSpace(top)))
	return hex.EncodeToString(h[:8])
}

// Small sets per entry: a few distinct values are enough to see a pattern.
const maxValues = 8

func addUnique(list []string, v string) []string {
	if v == "" || slices.Contains(list, v) || len(list) >= maxValues {
		return list
	}
	return append(list, v)
}

// clean drops control characters (except newlines and tabs), trims and caps
// the length at n bytes on a rune boundary.
func clean(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if r < 0x20 || r == 0x7f || r == utf8.RuneError {
			return -1
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n] + "…"
}
