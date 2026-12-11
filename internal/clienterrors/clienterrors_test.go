package clienterrors

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestMergesIdenticalErrors(t *testing.T) {
	s := New()
	r := Report{Message: "x is undefined", Source: "window", Stack: "at f (app.js:1:2)\nat g (app.js:3:4)", Page: "/room/:id", Browser: "Chrome 131 · macOS"}
	s.Add(r)
	r.Stack = "at f (app.js:1:2)\nat h (app.js:9:9)" // same top frame, different caller
	r.Browser = "Firefox 133 · Linux"
	s.Add(r)

	list := s.List()
	if len(list) != 1 {
		t.Fatalf("want 1 entry, got %d", len(list))
	}
	e := list[0]
	if e.Count != 2 {
		t.Errorf("count = %d, want 2", e.Count)
	}
	if len(e.Browsers) != 2 || len(e.Pages) != 1 {
		t.Errorf("browsers %v pages %v", e.Browsers, e.Pages)
	}
}

func TestRejectsEmptyAndCleans(t *testing.T) {
	s := New()
	if s.Add(Report{Message: "  \x00 "}) {
		t.Fatal("empty message accepted")
	}
	s.Add(Report{Message: "bad\x1b[31m colour " + strings.Repeat("é", 400)})
	e := s.List()[0]
	if strings.ContainsRune(e.Message, 0x1b) {
		t.Error("control character kept")
	}
	if len(e.Message) > maxMessageLen+len("…") {
		t.Errorf("message not capped: %d bytes", len(e.Message))
	}
	if !strings.HasSuffix(e.Message, "…") {
		t.Error("capped message should end with an ellipsis")
	}
}

func TestBoundedAndNewestFirst(t *testing.T) {
	s := New()
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	i := 0
	s.now = func() time.Time { return base.Add(time.Duration(i) * time.Second) }
	for i = 0; i < MaxEntries+5; i++ {
		s.Add(Report{Message: fmt.Sprintf("error %d", i)})
	}
	list := s.List()
	if len(list) != MaxEntries {
		t.Fatalf("len = %d, want %d", len(list), MaxEntries)
	}
	if list[0].Message != fmt.Sprintf("error %d", MaxEntries+4) {
		t.Errorf("newest first: got %q", list[0].Message)
	}
	for _, e := range list {
		if e.Message == "error 0" {
			t.Error("oldest entry was not evicted")
		}
	}
	s.Clear()
	if len(s.List()) != 0 {
		t.Error("Clear left entries")
	}
}
