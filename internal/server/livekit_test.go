package server_test

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

// signedWebhook builds a webhook request signed like livekit-server does,
// with the API key/secret from newEnv.
func (e *env) webhook(t *testing.T, body string, secret string) int {
	t.Helper()
	sum := sha256.Sum256([]byte(body))
	claims, _ := json.Marshal(map[string]any{
		"iss": "devkey", "nbf": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(),
		"sha256": base64.StdEncoding.EncodeToString(sum[:]),
	})
	input := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`)) + "." + base64.RawURLEncoding.EncodeToString(claims)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(input))
	req, _ := http.NewRequest("POST", e.srv.URL+"/api/livekit/webhook", bytes.NewReader([]byte(body)))
	// Server-to-server: no Origin, no Sec-Fetch-Site (the CSRF check must not apply).
	req.Header.Set("Authorization", input+"."+base64.RawURLEncoding.EncodeToString(mac.Sum(nil)))
	req.Header.Set("Content-Type", "application/webhook+json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp.StatusCode
}

func TestLiveKitWebhook(t *testing.T) {
	e := setup(t)
	alice := e.client()
	aliceID := alice.register("alice")
	_, body := alice.do("POST", "/api/rooms", map[string]string{"name": "Hands"})
	roomID := body["room"].(map[string]any)["id"].(string)

	joined := `{"event":"participant_joined","room":{"name":"` + roomID + `"},"participant":{"sid":"PA_1","identity":"` + aliceID + `"}}`
	if code := e.webhook(t, joined, "wrong-secret-wrong-secret-wrong-secret"); code != http.StatusUnauthorized {
		t.Fatalf("bad signature: %d", code)
	}
	if e.hub.InMedia(roomID, aliceID) {
		t.Fatal("unsigned webhook changed state")
	}
	if code := e.webhook(t, joined, "dev-secret-dev-secret-dev-secret-dev-secret"); code != http.StatusNoContent {
		t.Fatalf("signed webhook: %d", code)
	}
	if !e.hub.InMedia(roomID, aliceID) || e.hub.Snapshot().InMedia != 1 {
		t.Fatal("participant_joined not recorded")
	}
	left := `{"event":"participant_left","room":{"name":"` + roomID + `"},"participant":{"sid":"PA_1","identity":"` + aliceID + `"}}`
	if code := e.webhook(t, left, "dev-secret-dev-secret-dev-secret-dev-secret"); code != http.StatusNoContent || e.hub.InMedia(roomID, aliceID) {
		t.Fatalf("participant_left: %d", code)
	}

}
