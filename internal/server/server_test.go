package server_test

// Integration test against a real PostgreSQL database.
// Run with:  VOXELY_TEST_DATABASE_URL=postgres://… go test ./internal/server/
// (skipped when the variable is not set – CI provides a database service).

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/strkev/voxely/internal/config"
	"github.com/strkev/voxely/internal/db"
	"github.com/strkev/voxely/internal/realtime"
	"github.com/strkev/voxely/internal/server"
	"github.com/strkev/voxely/internal/store"
)

type env struct {
	t      *testing.T
	srv    *httptest.Server
	origin string
	st     *store.Store
	pool   *pgxpool.Pool
	hub    *realtime.Hub
	server *server.Server
}

func setup(t *testing.T) *env {
	t.Helper()
	dsn := os.Getenv("VOXELY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("VOXELY_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := db.Open(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	// Fresh schema for every run.
	if _, err := pool.Exec(ctx, `DROP SCHEMA public CASCADE; CREATE SCHEMA public;`); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return newEnv(t, pool)
}

func newEnv(t *testing.T, pool *pgxpool.Pool) *env {
	e := &env{t: t, pool: pool}
	st := store.New(pool)
	e.st = st
	cfg := &config.Config{
		Env:                "development",
		LiveKitAPIKey:      "devkey",
		LiveKitAPISecret:   "dev-secret-dev-secret-dev-secret-dev-secret",
		LiveKitInternalURL: "http://127.0.0.1:1",
		SessionTTL:         time.Hour,
		InviteTTL:          time.Hour,
		InviteMaxOpen:      2,
	}
	// The origin is only known once the test server listens.
	var handler http.Handler
	e.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { handler.ServeHTTP(w, r) }))
	t.Cleanup(e.srv.Close)
	e.origin = e.srv.URL
	cfg.PublicOrigin = e.origin
	u, _ := url.Parse(e.origin)
	hub := realtime.NewHub(st, []string{u.Host})
	e.hub = hub
	e.server = server.New(cfg, st, hub, http.Dir(t.TempDir()))
	handler = e.server.Handler()
	return e
}

type client struct {
	e    *env
	http *http.Client
}

func (e *env) client() *client {
	jar, _ := cookiejar.New(nil)
	return &client{e: e, http: &http.Client{Jar: jar, Timeout: 10 * time.Second}}
}

func (c *client) do(method, path string, body any, headers ...string) (int, map[string]any) {
	c.e.t.Helper()
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, c.e.srv.URL+path, r)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", c.e.origin)
	for i := 0; i+1 < len(headers); i += 2 {
		if headers[i+1] == "" {
			req.Header.Del(headers[i])
		} else {
			req.Header.Set(headers[i], headers[i+1])
		}
	}
	resp, err := c.http.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer resp.Body.Close()
	out := map[string]any{}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func (c *client) register(name string) string {
	c.e.t.Helper()
	code, body := c.do("POST", "/api/auth/register", map[string]string{"name": name, "password": "password-" + name})
	if code != http.StatusCreated && code != http.StatusOK {
		c.e.t.Fatalf("register %s: %d %v", name, code, body)
	}
	if _, leaked := body["token"]; leaked {
		c.e.t.Fatal("register must not return a token to JavaScript")
	}
	return body["user"].(map[string]any)["id"].(string)
}

type wsConn struct {
	t  *testing.T
	ws *websocket.Conn
}

func (c *client) ws() *wsConn {
	c.e.t.Helper()
	u, _ := url.Parse(c.e.srv.URL)
	hdr := http.Header{}
	hdr.Set("Origin", c.e.origin)
	for _, ck := range c.http.Jar.Cookies(u) {
		hdr.Add("Cookie", ck.Name+"="+ck.Value)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	before := c.e.hub.Snapshot().Connections
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(c.e.srv.URL, "http")+"/ws", &websocket.DialOptions{HTTPHeader: hdr})
	if err != nil {
		c.e.t.Fatal(err)
	}
	c.e.t.Cleanup(func() { ws.CloseNow() })
	// The hub knows the connection only shortly after the handshake.
	for i := 0; i < 50 && c.e.hub.Snapshot().Connections <= before; i++ {
		time.Sleep(2 * time.Millisecond)
	}
	return &wsConn{t: c.e.t, ws: ws}
}

func (w *wsConn) send(event string, data any) {
	b, _ := json.Marshal(map[string]any{"t": event, "d": data})
	if err := w.ws.Write(context.Background(), websocket.MessageText, b); err != nil {
		w.t.Fatal(err)
	}
}

// expect reads messages until `event` arrives (other events are skipped).
func (w *wsConn) expect(event string) map[string]any {
	w.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		_, b, err := w.ws.Read(ctx)
		if err != nil {
			w.t.Fatalf("waiting for %s: %v", event, err)
		}
		var m struct {
			T string         `json:"t"`
			D map[string]any `json:"d"`
		}
		if json.Unmarshal(b, &m) == nil && m.T == event {
			return m.D
		}
	}
}

// expectFirstOf reads until one of the events arrives and returns its name.
func (w *wsConn) expectFirstOf(events ...string) string {
	w.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		_, b, err := w.ws.Read(ctx)
		if err != nil {
			w.t.Fatalf("waiting for %v: %v", events, err)
		}
		var m struct {
			T string `json:"t"`
		}
		if json.Unmarshal(b, &m) == nil && slices.Contains(events, m.T) {
			return m.T
		}
	}
}

func pubKey(t *testing.T) string {
	k, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(k.PublicKey().Bytes())
}

func TestEndToEnd(t *testing.T) {
	e := setup(t)
	alice, bob, carol := e.client(), e.client(), e.client()
	aliceID := alice.register("alice")
	bobID := bob.register("bob")
	carol.register("carol")

	// ── CSRF: state-changing API calls need our Origin ──────────────────
	if code, _ := alice.do("POST", "/api/rooms", map[string]any{}, "Origin", "https://evil.example"); code != http.StatusForbidden {
		t.Fatalf("cross-origin POST allowed: %d", code)
	}
	if code, _ := alice.do("POST", "/api/rooms", map[string]any{}, "Origin", ""); code != http.StatusForbidden {
		t.Fatalf("POST without Origin/Sec-Fetch-Site allowed: %d", code)
	}

	// ── strict JSON ─────────────────────────────────────────────────────
	if code, _ := alice.do("PATCH", "/api/auth/me", map[string]any{"isAdmin": true}); code != http.StatusBadRequest {
		t.Fatalf("unknown field accepted: %d", code)
	}

	// ── auth ────────────────────────────────────────────────────────────
	if code, body := alice.do("GET", "/api/auth/me", nil); code != 200 || body["user"].(map[string]any)["name"] != "alice" {
		t.Fatalf("me: %d %v", code, body)
	}
	anon := e.client()
	if code, _ := anon.do("GET", "/api/auth/me", nil); code != http.StatusUnauthorized {
		t.Fatalf("anonymous me: %d", code)
	}
	if code, _ := anon.do("POST", "/api/auth/login", map[string]string{"name": "alice", "password": "nope-nope"}); code != http.StatusUnauthorized {
		t.Fatalf("bad login: %d", code)
	}

	// ── friends ─────────────────────────────────────────────────────────
	if code, body := alice.do("POST", "/api/friends/request", map[string]string{"name": "bob"}); code >= 300 {
		t.Fatalf("friend request: %d %v", code, body)
	}
	_, reqs := bob.do("GET", "/api/friends/requests", nil)
	incoming := reqs["incoming"].([]any)
	if len(incoming) != 1 {
		t.Fatalf("bob incoming: %v", reqs)
	}
	reqID := incoming[0].(map[string]any)["id"].(string)
	if code, body := bob.do("POST", "/api/friends/requests/"+reqID+"/accept", nil); code >= 300 {
		t.Fatalf("accept: %d %v", code, body)
	}
	_, fr := alice.do("GET", "/api/friends", nil)
	if f := fr["friends"].([]any); len(f) != 1 || f[0].(map[string]any)["id"] != bobID {
		t.Fatalf("alice friends: %v", fr)
	}

	// ── rooms ───────────────────────────────────────────────────────────
	code, body := alice.do("POST", "/api/rooms", map[string]any{})
	if code >= 300 {
		t.Fatalf("create room: %d %v", code, body)
	}
	roomID := body["room"].(map[string]any)["id"].(string)
	if len(roomID) != 22 {
		t.Fatalf("room id not 128-bit: %q", roomID)
	}
	// Knowing the id is not enough (rooms are not shared by link).
	for name, c := range map[string]*client{"bob (friend)": bob, "carol (stranger)": carol} {
		if code, _ := c.do("GET", "/api/rooms/"+roomID, nil); code != http.StatusForbidden {
			t.Fatalf("%s opened an uninvited room: %d", name, code)
		}
	}
	if code, _ := alice.do("GET", "/api/rooms/"+roomID, nil); code != 200 {
		t.Fatalf("creator get room: %d", code)
	}
	if code, _ := bob.do("GET", "/api/rooms/AAAAAAAAAAAAAAAAAAAAAA", nil); code != http.StatusNotFound {
		t.Fatalf("unknown room: %d", code)
	}
	// No LiveKit token before joining via the hub (key exchange first).
	if code, _ := alice.do("POST", "/api/livekit/token", map[string]string{"roomId": roomID}); code != http.StatusConflict {
		t.Fatalf("token before join: %d", code)
	}

	// ── realtime: join + E2EE key relay ─────────────────────────────────
	wa, wb := alice.ws(), bob.ws()
	wa.send("room:join", map[string]string{"roomId": roomID, "publicKey": pubKey(t)})
	joinedA := wa.expect("room:joined")
	if len(joinedA["members"].([]any)) != 0 {
		t.Fatalf("alice should be alone: %v", joinedA)
	}
	aliceConn := joinedA["self"].(map[string]any)["connId"].(string)

	// Open to friends: friends of someone inside may enter, others may not.
	wa.send("room:set-open", map[string]any{"roomId": roomID, "isOpen": true})
	wa.expect("room:open-status")
	if code, _ := bob.do("GET", "/api/rooms/"+roomID, nil); code != 200 {
		t.Fatalf("friend could not enter an open room: %d", code)
	}
	if code, _ := carol.do("GET", "/api/rooms/"+roomID, nil); code != http.StatusForbidden {
		t.Fatalf("stranger entered an open room: %d", code)
	}
	wa.send("room:set-open", map[string]any{"roomId": roomID, "isOpen": false})
	wa.expect("room:open-status")
	if code, _ := bob.do("GET", "/api/rooms/"+roomID, nil); code != http.StatusForbidden {
		t.Fatalf("friend entered a closed room: %d", code)
	}
	// An invitation lets the friend in, also while the room is closed.
	wa.send("friend:invite", map[string]string{"friendId": bobID, "roomId": roomID})
	wb.expect("friend:invite-received")

	wb.send("room:join", map[string]string{"roomId": roomID, "publicKey": pubKey(t)})
	joinedB := wb.expect("room:joined")
	bobConn := joinedB["self"].(map[string]any)["connId"].(string)
	if m := joinedB["members"].([]any); len(m) != 1 || m[0].(map[string]any)["connId"] != aliceConn {
		t.Fatalf("bob should see alice: %v", joinedB)
	}
	if mj := wa.expect("room:member-joined"); mj["connId"] != bobConn {
		t.Fatalf("member-joined: %v", mj)
	}
	wa.send("e2ee:key", map[string]any{"to": bobConn, "keyIndex": 0, "payload": "b3BhcXVlLWNpcGhlcnRleHQ="})
	if k := wb.expect("e2ee:key"); k["from"] != aliceConn || k["payload"] != "b3BhcXVlLWNpcGhlcnRleHQ=" {
		t.Fatalf("key relay: %v", k)
	}
	code, body = alice.do("POST", "/api/livekit/token", map[string]string{"roomId": roomID})
	if code != 200 || body["token"] == "" || !strings.HasPrefix(body["url"].(string), "ws") {
		t.Fatalf("livekit token: %d %v", code, body)
	}
	if _, leaked := body["e2eeKey"]; leaked {
		t.Fatal("server must not hand out E2EE keys")
	}

	// Carol is not in the room and cannot relay into it.
	wc := carol.ws()
	wc.send("e2ee:key", map[string]any{"to": bobConn, "keyIndex": 0, "payload": "eA=="})

	// ── private call rooms ──────────────────────────────────────────────
	wa.send("room:leave", map[string]any{})
	wb.send("room:leave", map[string]any{})
	// An "accept" for a call that is not ringing must be ignored (otherwise a
	// friend could pull alice into a call or learn her current room id).
	wb.send("call:response", map[string]any{"callerId": aliceID, "accepted": true})
	wb.send("presence:request-sync", nil) // round trip: the response above has been handled
	wb.expect("friend:online-list")
	wa.send("call:initiate", map[string]string{"friendId": bobID})
	wb.expect("call:incoming")
	wb.send("call:response", map[string]any{"callerId": aliceID, "accepted": false})
	if got := wa.expectFirstOf("call:accepted", "call:rejected"); got != "call:rejected" {
		t.Fatalf("unsolicited call:response was honoured (%s)", got)
	}
	// A declined call cannot be accepted afterwards.
	wb.send("call:response", map[string]any{"callerId": aliceID, "accepted": true})

	wa.send("call:initiate", map[string]string{"friendId": bobID})
	inc := wb.expect("call:incoming")
	if inc["caller"].(map[string]any)["id"] != aliceID {
		t.Fatalf("call:incoming: %v", inc)
	}
	wb.send("call:response", map[string]any{"callerId": aliceID, "accepted": true})
	acc := wa.expect("call:accepted")
	callRoom := acc["roomId"].(string)
	if code, _ := bob.do("GET", "/api/rooms/"+callRoom, nil); code != 200 {
		t.Fatalf("bob call room: %d", code)
	}
	if code, _ := carol.do("GET", "/api/rooms/"+callRoom, nil); code != http.StatusForbidden {
		t.Fatalf("carol must not access private call room: %d", code)
	}
	wc.send("room:join", map[string]string{"roomId": callRoom, "publicKey": pubKey(t)})
	if er := wc.expect("room:error"); er["code"] != "forbidden" {
		t.Fatalf("carol join call: %v", er)
	}

	// ── account deletion requires the password ─────────────────────────
	if code, _ := carol.do("DELETE", "/api/auth/me", map[string]string{"password": "wrong-password"}); code != http.StatusUnauthorized {
		t.Fatalf("delete with wrong password: %d", code)
	}
	if code, _ := carol.do("DELETE", "/api/auth/me", map[string]string{"password": "password-carol"}); code != http.StatusOK {
		t.Fatalf("delete account: %d", code)
	}
	if code, _ := carol.do("GET", "/api/auth/me", nil); code != http.StatusUnauthorized {
		t.Fatalf("deleted account still signed in: %d", code)
	}

	// ── logout revokes the session everywhere ───────────────────────────
	if code, _ := alice.do("POST", "/api/auth/logout", nil); code >= 300 {
		t.Fatalf("logout: %d", code)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		if _, _, err := wa.ws.Read(ctx); err != nil {
			if websocket.CloseStatus(err) != realtime.StatusSessionEnded {
				t.Fatalf("expected close 4401 after logout, got %v", err)
			}
			break
		}
	}
	if code, _ := alice.do("GET", "/api/auth/me", nil); code != http.StatusUnauthorized {
		t.Fatalf("session still valid after logout: %d", code)
	}
}
