package server_test

import (
	"context"
	"net/http"
	"slices"
	"testing"
)

// befriend makes a and b friends (a sends, b accepts).
func befriend(t *testing.T, a, b *client, bName string) {
	t.Helper()
	if code, body := a.do("POST", "/api/friends/request", map[string]string{"name": bName}); code >= 300 {
		t.Fatalf("friend request: %d %v", code, body)
	}
	_, reqs := b.do("GET", "/api/friends/requests", nil)
	for _, r := range reqs["incoming"].([]any) {
		id := r.(map[string]any)["id"].(string)
		if code, body := b.do("POST", "/api/friends/requests/"+id+"/accept", nil); code >= 300 {
			t.Fatalf("accept: %d %v", code, body)
		}
	}
}

func groupByID(t *testing.T, c *client, id string) map[string]any {
	t.Helper()
	code, body := c.do("GET", "/api/groups", nil)
	if code != http.StatusOK {
		t.Fatalf("list groups: %d %v", code, body)
	}
	for _, g := range body["groups"].([]any) {
		if gm := g.(map[string]any); gm["id"] == id {
			return gm
		}
	}
	return nil
}

func roleOf(g map[string]any, userID string) string {
	for _, m := range g["members"].([]any) {
		if mm := m.(map[string]any); mm["id"] == userID {
			return mm["role"].(string)
		}
	}
	return ""
}

func TestGroups(t *testing.T) {
	e := setup(t)
	alice, bob, carol, dave := e.client(), e.client(), e.client(), e.client()
	aliceID := alice.register("alice")
	bobID := bob.register("bob")
	carolID := carol.register("carol")
	daveID := dave.register("dave")
	befriend(t, alice, bob, "bob")
	befriend(t, alice, carol, "carol")
	befriend(t, bob, carol, "carol")

	// ── create: only friends of the creator become members ──────────────
	if code, _ := alice.do("POST", "/api/groups", map[string]any{"name": "  ", "memberIds": []string{}}); code != http.StatusBadRequest {
		t.Fatalf("group without name: %d", code)
	}
	code, body := alice.do("POST", "/api/groups", map[string]any{"name": "Gaming", "memberIds": []string{bobID, daveID}})
	if code != http.StatusCreated {
		t.Fatalf("create group: %d %v", code, body)
	}
	g := body["group"].(map[string]any)
	gid := g["id"].(string)
	if g["myRole"] != "owner" || roleOf(g, bobID) != "member" || roleOf(g, daveID) != "" {
		t.Fatalf("initial members wrong: %v", g)
	}
	if bg := groupByID(t, bob, gid); bg == nil || bg["myRole"] != "member" || bg["name"] != "Gaming" {
		t.Fatalf("bob's view: %v", bg)
	}

	// ── access: members only ────────────────────────────────────────────
	if code, _ := carol.do("GET", "/api/rooms/"+gid, nil); code != http.StatusForbidden {
		t.Fatalf("non-member opened group room: %d", code)
	}
	wd := dave.ws()
	wd.send("room:join", map[string]string{"roomId": gid, "publicKey": pubKey(t)})
	if errEv := wd.expect("room:error"); errEv["code"] != "forbidden" {
		t.Fatalf("dave joined: %v", errEv)
	}
	if code, _ := bob.do("GET", "/api/rooms/"+gid, nil); code != http.StatusOK {
		t.Fatalf("member can't open group room: %d", code)
	}
	// Groups are never purged for inactivity.
	if _, err := e.st.PurgeInactiveRooms(context.Background(), 0); err != nil {
		t.Fatal(err)
	}
	if groupByID(t, alice, gid) == nil {
		t.Fatal("group was purged as inactive")
	}

	// ── permissions ─────────────────────────────────────────────────────
	if code, _ := bob.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": carolID}); code != http.StatusForbidden {
		t.Fatalf("member added someone: %d", code)
	}
	if code, _ := bob.do("PATCH", "/api/groups/"+gid, map[string]string{"name": "Mine"}); code != http.StatusForbidden {
		t.Fatalf("member renamed: %d", code)
	}
	if code, _ := alice.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": daveID}); code != http.StatusForbidden {
		t.Fatalf("added a non-friend: %d", code)
	}
	if code, _ := alice.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": carolID}); code != http.StatusNoContent {
		t.Fatalf("owner add: %d", code)
	}
	if code, _ := alice.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": carolID}); code != http.StatusConflict {
		t.Fatalf("double add: %d", code)
	}
	if code, _ := bob.do("PUT", "/api/groups/"+gid+"/members/"+carolID+"/role", map[string]string{"role": "admin"}); code != http.StatusForbidden {
		t.Fatalf("member promoted: %d", code)
	}
	if code, _ := alice.do("PUT", "/api/groups/"+gid+"/members/"+bobID+"/role", map[string]string{"role": "owner"}); code != http.StatusBadRequest {
		t.Fatalf("second owner: %d", code)
	}
	if code, _ := alice.do("PUT", "/api/groups/"+gid+"/members/"+bobID+"/role", map[string]string{"role": "admin"}); code != http.StatusNoContent {
		t.Fatalf("promote: %d", code)
	}
	// An admin may rename and manage plain members, but not the owner.
	if code, _ := bob.do("PATCH", "/api/groups/"+gid, map[string]string{"name": "Gaming Night"}); code != http.StatusNoContent {
		t.Fatalf("admin rename: %d", code)
	}
	if code, _ := bob.do("DELETE", "/api/groups/"+gid+"/members/"+aliceID, nil); code != http.StatusForbidden {
		t.Fatalf("admin removed owner: %d", code)
	}
	if code, _ := bob.do("DELETE", "/api/groups/"+gid, nil); code != http.StatusForbidden {
		t.Fatalf("admin deleted group: %d", code)
	}
	if code, _ := carol.do("PUT", "/api/groups/"+gid+"/notify", map[string]bool{"notify": false}); code != http.StatusNoContent {
		t.Fatalf("notify toggle: %d", code)
	}

	// ── live presence and removal ───────────────────────────────────────
	wa, wc := alice.ws(), carol.ws()
	wc.send("room:join", map[string]string{"roomId": gid, "publicKey": pubKey(t)})
	wc.expect("room:joined")
	if p := wa.expect("group:presence"); p["roomId"] != gid || len(p["participants"].([]any)) != 1 {
		t.Fatalf("presence: %v", p)
	}
	if code, _ := bob.do("DELETE", "/api/groups/"+gid+"/members/"+carolID, nil); code != http.StatusOK {
		t.Fatalf("admin removed member: %d", code)
	}
	if ev := wc.expect("room:removed"); ev["roomId"] != gid {
		t.Fatalf("removed event: %v", ev)
	}
	if code, _ := carol.do("POST", "/api/livekit/token", map[string]string{"roomId": gid}); code != http.StatusForbidden {
		t.Fatalf("removed member got a token: %d", code)
	}
	if groupByID(t, carol, gid) != nil {
		t.Fatal("removed member still lists the group")
	}

	// ── calls from a group room ring members only ───────────────────────
	wb := bob.ws()
	wb.send("room:join", map[string]string{"roomId": gid, "publicKey": pubKey(t)})
	wb.expect("room:joined")
	wb.send("call:initiate", map[string]string{"friendId": carolID})
	if ev := wb.expect("call:not-member"); ev["friendId"] != carolID {
		t.Fatalf("call to non-member: %v", ev)
	}
	wb.send("call:initiate", map[string]string{"friendId": aliceID})
	wb.expect("call:ringing")
	if inc := wa.expect("call:incoming"); inc == nil {
		t.Fatal("member was not called")
	}
	wb.send("call:terminate", map[string]string{"friendId": aliceID})
	wa.expect("call:terminated")
	wb.send("room:leave", map[string]string{})

	// ── owner leaves: the admin takes over ──────────────────────────────
	if code, body := alice.do("DELETE", "/api/groups/"+gid+"/members/"+aliceID, nil); code != http.StatusOK || body["groupDeleted"] != false {
		t.Fatalf("owner leave: %d %v", code, body)
	}
	if bg := groupByID(t, bob, gid); bg == nil || bg["myRole"] != "owner" || bg["name"] != "Gaming Night" {
		t.Fatalf("bob should own the group now: %v", bg)
	}

	// ── account deletion hands the group over, last one out deletes it ──
	if code, _ := bob.do("POST", "/api/groups/"+gid+"/members", map[string]string{"userId": carolID}); code != http.StatusNoContent {
		t.Fatalf("re-add carol: %d", code)
	}
	if code, body := bob.do("DELETE", "/api/auth/me", map[string]string{"password": "password-bob"}); code != http.StatusOK {
		t.Fatalf("delete bob: %d %v", code, body)
	}
	if cg := groupByID(t, carol, gid); cg == nil || cg["myRole"] != "owner" {
		t.Fatalf("carol should own the group after bob left: %v", cg)
	}
	if code, body := carol.do("DELETE", "/api/groups/"+gid+"/members/"+carolID, nil); code != http.StatusOK || body["groupDeleted"] != true {
		t.Fatalf("last member leave: %d %v", code, body)
	}
	if code, _ := carol.do("GET", "/api/rooms/"+gid, nil); code != http.StatusNotFound {
		t.Fatalf("empty group still exists: %d", code)
	}

	// ── owner deletes a group ───────────────────────────────────────────
	_, body = alice.do("POST", "/api/groups", map[string]any{"name": "Short-lived", "memberIds": []string{carolID}})
	gid2 := body["group"].(map[string]any)["id"].(string)
	if code, _ := carol.do("DELETE", "/api/groups/"+gid2, nil); code != http.StatusForbidden {
		t.Fatalf("member deleted group: %d", code)
	}
	if code, _ := alice.do("DELETE", "/api/groups/"+gid2, nil); code != http.StatusNoContent {
		t.Fatalf("owner delete: %d", code)
	}
	if groupByID(t, carol, gid2) != nil {
		t.Fatal("deleted group still listed")
	}
}

// The list of groups loads all members at once: each group must get its own
// ones, in order, with their own read state.
func TestGroupListMembers(t *testing.T) {
	e := setup(t)
	names := []string{"alice", "bob", "carol", "dave"}
	people, ids := map[string]*client{}, map[string]string{}
	for _, n := range names {
		people[n] = e.client()
		ids[n] = people[n].registerWithKeys(n)
	}
	alice := people["alice"]
	for _, n := range names[1:] {
		befriend(t, alice, people[n], n)
	}
	want := map[string][]string{}
	for name, members := range map[string][]string{"One": {"dave", "bob"}, "Two": {"carol"}, "Alone": {}, "All": {"dave", "carol", "bob"}} {
		memberIDs := []string{}
		for _, m := range members {
			memberIDs = append(memberIDs, ids[m])
		}
		code, body := alice.do("POST", "/api/groups", map[string]any{"name": name, "memberIds": memberIDs})
		if code != http.StatusCreated {
			t.Fatalf("create group: %d %v", code, body)
		}
		slices.Sort(members)
		want[body["group"].(map[string]any)["id"].(string)] = append([]string{"alice"}, members...)
	}
	// Bob has read a different number of messages in each group.
	read := map[string]float64{}
	for id, members := range want {
		if !slices.Contains(members, "bob") {
			continue
		}
		var userIDs []string
		for _, m := range members {
			userIDs = append(userIDs, ids[m])
		}
		if code, body := alice.do("POST", "/api/groups/"+id+"/chat/epochs", map[string]any{"epoch": 1, "keys": epochKeys(userIDs...)}); code != http.StatusNoContent {
			t.Fatalf("epoch: %d %v", code, body)
		}
		for range len(read) + 1 {
			_, body := postMsg(alice, id, 1)
			read[id] = body["message"].(map[string]any)["seq"].(float64)
		}
		people["bob"].do("PUT", "/api/groups/"+id+"/chat/read", map[string]any{"seq": read[id]})
	}

	_, body := alice.do("GET", "/api/groups", nil)
	groups := body["groups"].([]any)
	if len(groups) != len(want) {
		t.Fatalf("%d groups", len(groups))
	}
	for _, g := range groups {
		id := g.(map[string]any)["id"].(string)
		var got []string
		for _, m := range g.(map[string]any)["members"].([]any) {
			mm := m.(map[string]any)
			got = append(got, mm["name"].(string))
			if mm["name"] == "bob" && mm["readSeq"] != read[id] {
				t.Errorf("bob read up to %v, want %v", mm["readSeq"], read[id])
			}
			if mm["id"] != ids[mm["name"].(string)] {
				t.Errorf("%v has the id %v", mm["name"], mm["id"])
			}
		}
		if !slices.Equal(got, want[id]) {
			t.Errorf("members %v, want %v", got, want[id])
		}
	}
	// Somebody without a group.
	erin := e.client()
	erin.register("erin")
	if _, body := erin.do("GET", "/api/groups", nil); len(body["groups"].([]any)) != 0 {
		t.Fatalf("erin's groups: %v", body)
	}
}
