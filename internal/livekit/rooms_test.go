package livekit

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRoomServiceRemoveParticipant(t *testing.T) {
	var gotPath, gotBody string
	var grant VideoGrant
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		parts := strings.Split(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), ".")
		if len(parts) == 3 {
			raw, _ := base64.RawURLEncoding.DecodeString(parts[1])
			var c claims
			_ = json.Unmarshal(raw, &c)
			grant = c.Video
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()

	rs := RoomService{BaseURL: srv.URL, APIKey: "k", APISecret: "secret-secret-secret-secret-secret"}
	if err := rs.RemoveParticipant(context.Background(), "room1", "user1"); err != nil {
		t.Fatal(err)
	}
	if gotPath != "/twirp/livekit.RoomService/RemoveParticipant" {
		t.Fatalf("path %q", gotPath)
	}
	if !strings.Contains(gotBody, `"identity":"user1"`) || !strings.Contains(gotBody, `"room":"room1"`) {
		t.Fatalf("body %q", gotBody)
	}
	if !grant.RoomAdmin || grant.Room != "room1" || grant.RoomJoin {
		t.Fatalf("grant %+v", grant)
	}
}

func TestRoomServiceNotFoundIsFine(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, `{"code":"not_found"}`, http.StatusNotFound)
	}))
	defer srv.Close()
	rs := RoomService{BaseURL: srv.URL, APIKey: "k", APISecret: "s"}
	if err := rs.DeleteRoom(context.Background(), "gone"); err != nil {
		t.Fatalf("404 should be ignored: %v", err)
	}
}
