package server_test

import (
	"net/http"
	"testing"
)

// Unread counts, marking the chat read, and arranging groups on the dashboard.
func TestGroupUnreadAndLayout(t *testing.T) {
	e := setup(t)
	alice, bob, dave := e.client(), e.client(), e.client()
	aliceID := alice.registerWithKeys("alice")
	bobID := bob.registerWithKeys("bob")
	dave.registerWithKeys("dave")
	befriend(t, alice, bob, "bob")

	newGroup := func(name string) string {
		t.Helper()
		code, body := alice.do("POST", "/api/groups", map[string]any{"name": name, "memberIds": []string{bobID}})
		if code != http.StatusCreated {
			t.Fatalf("create group: %d %v", code, body)
		}
		return body["group"].(map[string]any)["id"].(string)
	}
	g1, g2, g3, g4 := newGroup("Delta"), newGroup("Alpha"), newGroup("Charlie"), newGroup("Bravo")

	// ── unread ──────────────────────────────────────────────────────────
	base := "/api/groups/" + g1 + "/chat"
	if code, body := alice.do("POST", base+"/epochs", map[string]any{"epoch": 1, "keys": epochKeys(aliceID, bobID)}); code != http.StatusNoContent {
		t.Fatalf("epoch: %d %v", code, body)
	}
	var lastSeq float64
	for i := 0; i < 3; i++ {
		code, body := postMsg(alice, g1, 1)
		if code != http.StatusCreated {
			t.Fatalf("post: %d %v", code, body)
		}
		lastSeq = body["message"].(map[string]any)["seq"].(float64)
	}
	if u := groupByID(t, bob, g1)["unread"]; u != float64(3) {
		t.Fatalf("bob unread = %v, want 3", u)
	}
	if u := groupByID(t, alice, g1)["unread"]; u != float64(0) {
		t.Fatalf("own messages count as unread: %v", u)
	}
	if code, _ := bob.do("PUT", base+"/read", map[string]any{"seq": lastSeq - 1}); code != http.StatusNoContent {
		t.Fatalf("mark read: %d", code)
	}
	if u := groupByID(t, bob, g1)["unread"]; u != float64(1) {
		t.Fatalf("bob unread after partial read = %v, want 1", u)
	}
	// The read position never moves back.
	bob.do("PUT", base+"/read", map[string]any{"seq": lastSeq})
	bob.do("PUT", base+"/read", map[string]any{"seq": 1})
	if u := groupByID(t, bob, g1)["unread"]; u != float64(0) {
		t.Fatalf("bob unread after read = %v, want 0", u)
	}
	if code, _ := dave.do("PUT", base+"/read", map[string]any{"seq": lastSeq}); code != http.StatusNotFound {
		t.Fatalf("non-member marks read: %d", code)
	}

	// ── layout ──────────────────────────────────────────────────────────
	order := func(c *client) []string {
		t.Helper()
		_, body := c.do("GET", "/api/groups", nil)
		var ids []string
		for _, g := range body["groups"].([]any) {
			ids = append(ids, g.(map[string]any)["id"].(string))
		}
		return ids
	}
	same := func(got, want []string) bool {
		if len(got) != len(want) {
			return false
		}
		for i := range got {
			if got[i] != want[i] {
				return false
			}
		}
		return true
	}
	// Not arranged yet: by name.
	if got := order(alice); !same(got, []string{g2, g4, g3, g1}) {
		t.Fatalf("default order %v", got)
	}
	if code, body := alice.do("PUT", "/api/groups/layout", map[string]any{
		"order": []string{g3, g1, g2, g4}, "pinned": []string{g1},
	}); code != http.StatusNoContent {
		t.Fatalf("layout: %d %v", code, body)
	}
	if got := order(alice); !same(got, []string{g1, g3, g2, g4}) {
		t.Fatalf("arranged order %v", got)
	}
	if g := groupByID(t, alice, g1); g["pinned"] != true {
		t.Fatalf("g1 not pinned: %v", g["pinned"])
	}
	// Per user: bob's list is untouched.
	if got := order(bob); !same(got, []string{g2, g4, g3, g1}) {
		t.Fatalf("bob's order changed: %v", got)
	}
	if code, _ := alice.do("PUT", "/api/groups/layout", map[string]any{
		"order": []string{g1, g2, g3, g4}, "pinned": []string{g1, g2, g3, g4},
	}); code != http.StatusBadRequest {
		t.Fatalf("more than 3 pinned: %d", code)
	}
	// Someone else's group ids are ignored.
	if code, _ := dave.do("PUT", "/api/groups/layout", map[string]any{"order": []string{g1}, "pinned": []string{g1}}); code != http.StatusNoContent {
		t.Fatalf("layout with foreign ids: %d", code)
	}
	if g := groupByID(t, alice, g1); g["pinned"] != true {
		t.Fatal("another user's layout changed alice's pin")
	}
}
