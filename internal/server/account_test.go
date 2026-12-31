package server_test

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/strkev/voxely/internal/push"
)

type fakeNotifier struct {
	mu      sync.Mutex
	devices int
	got     []push.Message
	to      []string
}

func (f *fakeNotifier) Notify(userID string, m push.Message) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.got = append(f.got, m)
	f.to = append(f.to, userID)
	return f.devices
}

func (f *fakeNotifier) types() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var t []string
	for _, m := range f.got {
		t = append(t, m.Type)
	}
	return strings.Join(t, ",")
}

// sent lists "type>user" of everything pushed so far.
func (f *fakeNotifier) sent() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, len(f.got))
	for i, m := range f.got {
		out[i] = m.Type + ">" + f.to[i]
	}
	return out
}

func (c *client) login(name string) {
	c.e.t.Helper()
	if code, body := c.do("POST", "/api/auth/login", map[string]string{"name": name, "password": "password-" + name}); code != 200 {
		c.e.t.Fatalf("login %s: %d %v", name, code, body)
	}
}

func TestDevices(t *testing.T) {
	e := setup(t)
	phone, laptop := e.client(), e.client()
	phone.register("dora")
	laptop.login("dora")

	code, body := phone.do("GET", "/api/auth/devices", nil)
	devices, _ := body["devices"].([]any)
	if code != 200 || len(devices) != 2 {
		t.Fatalf("devices: %d %v", code, body)
	}
	var laptopID string
	for _, d := range devices {
		m := d.(map[string]any)
		if _, leaked := m["hash"]; leaked {
			t.Fatal("token hash leaked")
		}
		if m["current"] != true {
			laptopID = m["id"].(string)
		}
	}
	if laptopID == "" {
		t.Fatal("no current device marked")
	}
	if code, _ := phone.do("DELETE", "/api/auth/devices/"+laptopID, nil); code != 200 {
		t.Fatalf("delete device: %d", code)
	}
	if code, _ := laptop.do("GET", "/api/auth/me", nil); code != http.StatusUnauthorized {
		t.Fatalf("revoked device still signed in: %d", code)
	}
	// Someone else's device id cannot be deleted.
	other := e.client()
	other.register("otto")
	_, ob := other.do("GET", "/api/auth/devices", nil)
	otherID := ob["devices"].([]any)[0].(map[string]any)["id"].(string)
	if code, _ := phone.do("DELETE", "/api/auth/devices/"+otherID, nil); code != http.StatusNotFound {
		t.Fatalf("deleted a foreign device: %d", code)
	}
	if code, _ := other.do("GET", "/api/auth/me", nil); code != 200 {
		t.Fatal("foreign device was signed out")
	}

	laptop.login("dora")
	if code, body := phone.do("POST", "/api/auth/devices/sign-out-others", nil); code != 200 || body["signedOut"].(float64) != 1 {
		t.Fatalf("sign out others: %d %v", code, body)
	}
	if code, _ := laptop.do("GET", "/api/auth/me", nil); code != http.StatusUnauthorized {
		t.Fatal("other device still signed in")
	}
	if code, _ := phone.do("GET", "/api/auth/me", nil); code != 200 {
		t.Fatal("current device was signed out")
	}
}

func TestUserInvites(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	alice := e.client()
	aliceID := alice.register("alice")

	if code, body := alice.do("GET", "/api/invites", nil); code != 200 || body["allowed"] != false {
		t.Fatalf("not allowed yet: %d %v", code, body)
	}
	if code, _ := alice.do("POST", "/api/invites", nil); code != http.StatusForbidden {
		t.Fatalf("created invite without permission: %d", code)
	}
	if err := e.st.SetCanInvite(ctx, aliceID, true); err != nil {
		t.Fatal(err)
	}
	code, body := alice.do("POST", "/api/invites", nil)
	if code != http.StatusCreated {
		t.Fatalf("create invite: %d %v", code, body)
	}
	invCode := body["invite"].(map[string]any)["code"].(string)
	if !strings.HasSuffix(body["link"].(string), "/register?invite="+invCode) {
		t.Fatalf("link: %v", body["link"])
	}
	alice.do("POST", "/api/invites", nil)
	if code, _ := alice.do("POST", "/api/invites", nil); code != http.StatusConflict {
		t.Fatalf("limit of open codes not enforced: %d", code)
	}

	// Register with the code (lower case, without dashes – normalised).
	bob := e.client()
	typed := strings.ToLower(strings.ReplaceAll(invCode, "-", ""))
	code, body = bob.do("POST", "/api/auth/register", map[string]string{"name": "bob", "password": "password-bob", "inviteCode": typed})
	if code != http.StatusCreated {
		t.Fatalf("register with invite: %d %v", code, body)
	}
	_, fr := bob.do("GET", "/api/friends", nil)
	if f := fr["friends"].([]any); len(f) != 1 || f[0].(map[string]any)["id"] != aliceID {
		t.Fatalf("inviter and invitee should be friends: %v", fr)
	}
	// Single use.
	carol := e.client()
	if code, _ := carol.do("POST", "/api/auth/register", map[string]string{"name": "carol", "password": "password-carol", "inviteCode": invCode}); code != http.StatusForbidden {
		t.Fatalf("invite code reused: %d", code)
	}
	// Admin sees who invited whom.
	users, _ := e.st.ListUsers(ctx)
	for _, u := range users {
		if u.Name == "bob" && (u.InvitedBy == nil || *u.InvitedBy != "alice") {
			t.Fatalf("invited_by not recorded: %+v", u)
		}
	}
	_, list := alice.do("GET", "/api/invites", nil)
	var used, open string
	for _, i := range list["invites"].([]any) {
		m := i.(map[string]any)
		if m["usedBy"] == "bob" {
			used = m["code"].(string)
		} else if m["usedAt"] == nil {
			open = m["code"].(string)
		}
	}
	if used != invCode || open == "" {
		t.Fatalf("invite list: %v", list)
	}
	// Revoke an open code; withdrawing the permission revokes the rest.
	if code, _ := alice.do("DELETE", "/api/invites/"+open, nil); code != 200 {
		t.Fatalf("revoke: %d", code)
	}
	if code, _ := carol.do("POST", "/api/auth/register", map[string]string{"name": "carol", "password": "password-carol", "inviteCode": open}); code != http.StatusForbidden {
		t.Fatalf("revoked code accepted: %d", code)
	}
	// Finished codes can be cleared from the own list; the admin still sees them.
	_, body = alice.do("POST", "/api/invites", nil)
	stillOpen := body["invite"].(map[string]any)["code"].(string)
	if code, _ := alice.do("POST", "/api/invites/"+stillOpen+"/hide", nil); code != http.StatusNotFound {
		t.Fatalf("open code hidden: %d", code)
	}
	for _, c := range []string{open, used} {
		if code, _ := alice.do("POST", "/api/invites/"+c+"/hide", nil); code != http.StatusNoContent {
			t.Fatalf("hide %s: %d", c, code)
		}
	}
	_, list = alice.do("GET", "/api/invites", nil)
	for _, i := range list["invites"].([]any) {
		if c := i.(map[string]any)["code"]; c == open || c == used {
			t.Fatalf("hidden code still listed: %v", c)
		}
	}
	if all, _ := e.st.Invites(ctx, ""); len(all) < 3 {
		t.Fatalf("admin list lost hidden codes: %d", len(all))
	}
	_, body = alice.do("POST", "/api/invites", nil)
	last := body["invite"].(map[string]any)["code"].(string)
	if err := e.st.SetCanInvite(ctx, aliceID, false); err != nil {
		t.Fatal(err)
	}
	all, _ := e.st.Invites(ctx, aliceID)
	for _, inv := range all {
		if inv.Code == last && inv.RevokedAt == nil {
			t.Fatal("withdrawing the permission must revoke open codes")
		}
	}
	if code, _ := carol.do("POST", "/api/auth/register", map[string]string{"name": "carol", "password": "password-carol", "inviteCode": "AAAA-BBBB-CCCC"}); code != http.StatusForbidden {
		t.Fatalf("unknown code accepted: %d", code)
	}
}

func subscription(t *testing.T, endpoint string) map[string]any {
	k, _ := ecdh.P256().GenerateKey(rand.Reader)
	auth := make([]byte, 16)
	_, _ = rand.Read(auth)
	return map[string]any{
		"endpoint": endpoint, "expirationTime": nil,
		"keys": map[string]string{
			"p256dh": base64.RawURLEncoding.EncodeToString(k.PublicKey().Bytes()),
			"auth":   base64.RawURLEncoding.EncodeToString(auth),
		},
	}
}

func TestPushSubscription(t *testing.T) {
	e := setup(t)
	p, err := push.New(context.Background(), e.st, "mailto:test@example.com")
	if err != nil {
		t.Fatal(err)
	}
	e.server.SetPush(p)
	alice := e.client()
	alice.register("alice")

	code, body := alice.do("GET", "/api/push", nil)
	if code != 200 || body["enabled"] != true || len(body["publicKey"].(string)) != 87 || body["subscribed"] != false {
		t.Fatalf("push status: %d %v", code, body)
	}
	if code, _ := alice.do("POST", "/api/push/subscription", subscription(t, "https://169.254.169.254/latest")); code != http.StatusBadRequest {
		t.Fatalf("SSRF endpoint accepted: %d", code)
	}
	bad := subscription(t, "https://fcm.googleapis.com/fcm/send/x")
	bad["keys"].(map[string]string)["auth"] = "AAAA"
	if code, _ := alice.do("POST", "/api/push/subscription", bad); code != http.StatusBadRequest {
		t.Fatalf("bad keys accepted: %d", code)
	}
	if code, _ := alice.do("POST", "/api/push/subscription", subscription(t, "https://fcm.googleapis.com/fcm/send/x")); code != http.StatusCreated {
		t.Fatalf("subscribe: %d", code)
	}
	if _, body := alice.do("GET", "/api/push", nil); body["subscribed"] != true {
		t.Fatal("not subscribed")
	}
	// Signing out removes the subscription together with the session.
	alice.do("POST", "/api/auth/logout", nil)
	alice.login("alice")
	if _, body := alice.do("GET", "/api/push", nil); body["subscribed"] != false {
		t.Fatal("subscription survived logout")
	}
}

func TestCallOfflineFriend(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	fake := &fakeNotifier{devices: 1}
	e.hub.SetNotifier(fake)

	alice, bob := e.client(), e.client()
	aliceID := alice.register("alice")
	_ = e.st.SetCanInvite(ctx, aliceID, true)
	_, body := alice.do("POST", "/api/invites", nil)
	bob.do("POST", "/api/auth/register", map[string]string{"name": "bob", "password": "password-bob",
		"inviteCode": body["invite"].(map[string]any)["code"].(string)})
	bobID := ""
	_, me := bob.do("GET", "/api/auth/me", nil)
	bobID = me["user"].(map[string]any)["id"].(string)

	wa := alice.ws()
	// Bob is offline but has a push subscription: it rings via push …
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	if r := wa.expect("call:ringing"); r["via"] != "push" {
		t.Fatalf("ringing: %v", r)
	}
	if fake.types() != "friend-joined,call" { // Alice was offline when Bob joined
		t.Fatalf("pushed: %s", fake.types())
	}
	// … and when Bob opens the app, the call is still ringing there.
	wb := bob.ws()
	inc := wb.expect("call:incoming")
	if inc["caller"].(map[string]any)["id"] != aliceID {
		t.Fatalf("incoming: %v", inc)
	}
	wb.send("call:response", map[string]any{"callerId": aliceID, "accepted": true})
	wa.expect("call:accepted")
	wb.expect("call:accepted")
	wb.ws.CloseNow()

	// The notification's buttons answer without opening the app first.
	waitOffline(t, e, bobID)
	answer := func(c *client, accept bool) (int, map[string]any) {
		return c.do("POST", "/api/calls/answer", map[string]any{"callerId": aliceID, "accept": accept})
	}
	if code, _ := answer(bob, true); code != http.StatusGone {
		t.Fatalf("answered although nothing rings: %d", code)
	}
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	wa.expect("call:ringing")
	fake.mu.Lock()
	if last := fake.got[len(fake.got)-1]; last.Type != "call" || last.CallerID != aliceID {
		t.Fatalf("pushed: %+v", last)
	}
	fake.mu.Unlock()
	if code, _ := answer(alice, true); code != http.StatusGone {
		t.Fatalf("the caller answered their own call: %d", code)
	}
	if code, _ := answer(e.client(), true); code != http.StatusUnauthorized {
		t.Fatalf("answered without an account: %d", code)
	}
	code, got := answer(bob, true)
	if acc := wa.expect("call:accepted"); code != 200 || got["roomId"] == "" || acc["roomId"] != got["roomId"] {
		t.Fatalf("accept: %d %v, caller got %v", code, got, acc)
	}
	if _, err := e.hub.CheckRoomAccess(ctx, bobID, got["roomId"].(string)); err != nil {
		t.Fatalf("bob can't join: %v", err)
	}
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	wa.expect("call:ringing")
	pushed := len(fake.sent())
	if code, got = answer(bob, false); code != 200 || got["roomId"] != "" {
		t.Fatalf("decline: %d %v", code, got)
	}
	wa.expect("call:rejected")
	if len(fake.sent()) != pushed {
		t.Fatalf("a declined call was reported as missed: %v", fake.sent())
	}

	// Cancelling a pushed call turns the notification into "missed call".
	waitOffline(t, e, bobID)
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	wa.expect("call:ringing")
	wa.send("call:terminate", map[string]string{"friendId": bobID})
	wa.send("presence:request-sync", nil)
	wa.expect("friend:online-list")
	if !strings.HasSuffix(fake.types(), "call,call-ended") {
		t.Fatalf("pushed: %s", fake.types())
	}

	// Offline without push: unreachable, nothing rings.
	fake.devices = 0
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	if r := wa.expect("call:ringing"); r["via"] != "none" {
		t.Fatalf("ringing without push: %v", r)
	}

	// Invisible looks exactly like offline (no push subscription → none).
	wb = bob.ws()
	wb.send("presence:set-status", map[string]string{"status": "invisible"})
	for wb.expect("friend:status-changed")["status"] != "invisible" {
	}
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	if r := wa.expect("call:ringing"); r["via"] != "none" {
		t.Fatalf("invisible callee: %v", r)
	}
	wb.send("presence:set-status", map[string]string{"status": "online"})
	for wb.expect("friend:status-changed")["status"] != "online" {
	}
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	if r := wa.expect("call:ringing"); r["via"] != "app" {
		t.Fatalf("online callee: %v", r)
	}

	// Declined on one device: the caller is told, and the callee's other
	// devices stop ringing.
	wb2 := bob.ws()
	wb.expect("call:incoming")
	wa.send("call:terminate", map[string]string{"friendId": bobID})
	wb.expect("call:terminated")
	wb2.expect("call:terminated")
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	wb.expect("call:incoming")
	wb2.expect("call:incoming")
	wb.send("call:response", map[string]any{"callerId": aliceID, "accepted": false})
	wa.expect("call:rejected")
	if h := wb2.expect("call:handled"); h["callerId"] != aliceID || h["accepted"] != false {
		t.Fatalf("handled: %v", h)
	}
}

// waitOffline waits until the hub noticed that all of a user's sockets closed.
func waitOffline(t *testing.T, e *env, userID string) {
	t.Helper()
	for range 100 {
		if len(e.hub.ConnectedSessions(userID)) == 0 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("user still connected")
}
