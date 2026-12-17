package server_test

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/strkev/voxely/internal/store"
)

// callList returns a user's recent calls as "outcome/direction/name/seen".
func (c *client) callList() (out []string, maxID float64) {
	c.e.t.Helper()
	code, body := c.do("GET", "/api/calls", nil)
	if code != http.StatusOK {
		c.e.t.Fatalf("calls: %d %v", code, body)
	}
	for _, x := range body["calls"].([]any) {
		m := x.(map[string]any)
		s := m["outcome"].(string) + "/out/"
		if m["incoming"].(bool) {
			s = m["outcome"].(string) + "/in/"
		}
		s += m["user"].(map[string]any)["name"].(string)
		if !m["seen"].(bool) {
			s += "/new"
		}
		out = append(out, s)
		maxID = max(maxID, m["id"].(float64))
	}
	return out, maxID
}

func (c *client) wantCalls(what string, want ...string) {
	c.e.t.Helper()
	got, _ := c.callList()
	if len(got) != len(want) {
		c.e.t.Fatalf("%s: got %v, want %v", what, got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			c.e.t.Fatalf("%s: got %v, want %v", what, got, want)
		}
	}
}

func TestRecentCalls(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	alice, bob, carol := e.client(), e.client(), e.client()
	aliceID, bobID := alice.register("alice"), bob.register("bob")
	carol.register("carol")
	befriend(t, alice, bob, "bob")

	// Bob is offline without push: he still finds the missed call later.
	wa := alice.ws()
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	wa.expect("calls:changed")
	bob.wantCalls("offline callee", "missed/in/alice/new")
	alice.wantCalls("caller", "missed/out/bob")

	// Redialling updates the entry; while it rings, it is not in the list.
	wb := bob.ws()
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	wb.expect("call:incoming")
	bob.wantCalls("ringing")
	wa.send("call:terminate", map[string]string{"friendId": bobID})
	wb.expect("calls:changed")
	bob.wantCalls("cancelled", "missed/in/alice/new")

	// Looking at the list clears the "new" mark, only for the callee's calls.
	_, upTo := bob.callList()
	if code, _ := bob.do("POST", "/api/calls/seen", map[string]any{"upTo": upTo}); code != http.StatusOK {
		t.Fatalf("seen: %d", code)
	}
	wb.expect("calls:changed")
	bob.wantCalls("seen", "missed/in/alice")

	// Answered and declined calls are recorded as such.
	wa.expect("calls:changed")
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	wb.expect("call:incoming")
	wb.send("call:response", map[string]any{"callerId": aliceID, "accepted": true})
	wb.expect("calls:changed")
	bob.wantCalls("answered", "answered/in/alice")
	wb.send("call:initiate", map[string]string{"friendId": aliceID})
	wa.expect("call:incoming")
	wa.send("call:response", map[string]any{"callerId": bobID, "accepted": false})
	wb.expect("calls:changed")
	alice.wantCalls("declined", "declined/in/bob", "answered/out/bob")
	bob.wantCalls("declined", "declined/out/alice", "answered/in/alice")

	// Nobody else sees them; clearing only empties the own list.
	carol.wantCalls("stranger")
	if code, _ := e.client().do("GET", "/api/calls", nil); code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d", code)
	}
	if code, _ := bob.do("DELETE", "/api/calls", nil); code != http.StatusOK {
		t.Fatalf("clear: %d", code)
	}
	bob.wantCalls("cleared")
	alice.wantCalls("other side keeps theirs", "declined/in/bob", "answered/out/bob")
	if ex, err := e.st.ExportUser(ctx, bobID); err != nil || len(ex.Calls) != 2 {
		t.Fatalf("export: %v %v", ex.Calls, err)
	}
	alice.do("DELETE", "/api/calls", nil)
	if n, err := e.st.PurgeCalls(ctx, 0); err != nil || n != 0 {
		t.Fatalf("rows left after both cleared: %d %v", n, err)
	}

	// Old calls go.
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	wb.expect("call:incoming")
	time.Sleep(10 * time.Millisecond)
	if n, err := e.st.PurgeCalls(ctx, time.Millisecond); err != nil || n != 1 {
		t.Fatalf("purge: %d %v", n, err)
	}
}

// Each list keeps its newest entries; a call goes once neither side has it.
func TestCallListLimit(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	alice, bob, carol := e.client(), e.client(), e.client()
	aliceID, bobID, carolID := alice.register("alice"), bob.register("bob"), carol.register("carol")

	// Bob's and Carol's calls to Alice, oldest first: 5 by Carol, then 50 by Bob.
	add := func(from string, n int, age string) {
		t.Helper()
		if _, err := e.pool.Exec(ctx, `
			INSERT INTO calls (caller_id, callee_id, outcome, started_at)
			SELECT $1, $2, 'missed', now() - $4::interval - i * interval '1 minute' FROM generate_series(1, $3::int) i`,
			from, aliceID, n, age); err != nil {
			t.Fatal(err)
		}
	}
	count := func(c *client) int { got, _ := c.callList(); return len(got) }
	add(carolID, 5, "2 days")
	add(bobID, store.CallListMax, "1 day")
	if n, err := e.st.PurgeCalls(ctx, store.CallHistoryAge); err != nil || n != 0 {
		t.Fatalf("purge: %d %v", n, err)
	}
	if a, c := count(alice), count(carol); a != store.CallListMax || c != 5 {
		t.Fatalf("alice %d, carol %d: carol must keep hers", a, c)
	}

	// Three more by Bob: his three oldest are beyond both lists and go.
	add(bobID, 3, "1 hour")
	if n, err := e.st.PurgeCalls(ctx, store.CallHistoryAge); err != nil || n != 3 {
		t.Fatalf("purge beyond both: %d %v", n, err)
	}
	// Carol clears: nobody has her calls any more.
	carol.do("DELETE", "/api/calls", nil)
	var left int
	if err := e.pool.QueryRow(ctx, `SELECT count(*) FROM calls`).Scan(&left); err != nil || left != store.CallListMax {
		t.Fatalf("left: %d %v", left, err)
	}
}
