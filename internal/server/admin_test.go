package server_test

import (
	"context"
	"net/http"
	"testing"
)

func TestAdminPanelAccess(t *testing.T) {
	e := setup(t)
	ctx := context.Background()

	alice := e.client()
	aliceID := alice.register("alice")
	bob := e.client()
	bob.register("bob")

	// Not an admin: the flag is false and the panel is forbidden.
	if _, body := alice.do("GET", "/api/auth/me", nil); body["isAdmin"] != false {
		t.Fatalf("isAdmin before grant: %v", body["isAdmin"])
	}
	for _, p := range []string{"/api/admin/overview", "/api/admin/users"} {
		if code, _ := alice.do("GET", p, nil); code != http.StatusForbidden {
			t.Fatalf("%s without rights: %d", p, code)
		}
	}
	// Signed out: unauthorized.
	if code, _ := e.client().do("GET", "/api/admin/overview", nil); code != http.StatusUnauthorized {
		t.Fatalf("overview signed out: %d", code)
	}

	if err := e.st.SetAdmin(ctx, aliceID, true); err != nil {
		t.Fatal(err)
	}
	if _, body := alice.do("GET", "/api/auth/me", nil); body["isAdmin"] != true {
		t.Fatalf("isAdmin after grant: %v", body["isAdmin"])
	}
	code, body := alice.do("GET", "/api/admin/overview", nil)
	if code != http.StatusOK {
		t.Fatalf("overview: %d %v", code, body)
	}
	if users := body["users"].(map[string]any); users["total"].(float64) != 2 {
		t.Fatalf("users.total = %v", users["total"])
	}
	if g := body["growth"].([]any); len(g) == 0 {
		t.Fatal("growth is empty")
	}
	code, body = alice.do("GET", "/api/admin/users", nil)
	if code != http.StatusOK || len(body["users"].([]any)) != 2 {
		t.Fatalf("users: %d %v", code, body)
	}
	// Bob still has no access.
	if code, _ := bob.do("GET", "/api/admin/users", nil); code != http.StatusForbidden {
		t.Fatalf("bob: %d", code)
	}

	// Update info (no checker configured in tests) and password-protected start.
	if code, _ := alice.do("GET", "/api/admin/update", nil); code != http.StatusOK {
		t.Fatalf("update info: %d", code)
	}
	if code, _ := bob.do("GET", "/api/admin/update", nil); code != http.StatusForbidden {
		t.Fatalf("update info as bob: %d", code)
	}
	if code, _ := bob.do("POST", "/api/admin/update", map[string]string{"version": "v9.9.9", "password": "password-bob"}); code != http.StatusForbidden {
		t.Fatalf("start update as bob: %d", code)
	}

	// Revoking takes effect on the next request.
	if err := e.st.SetAdmin(ctx, aliceID, false); err != nil {
		t.Fatal(err)
	}
	if code, _ := alice.do("GET", "/api/admin/overview", nil); code != http.StatusForbidden {
		t.Fatalf("overview after revoke: %d", code)
	}
}

func TestAdminActions(t *testing.T) {
	e := setup(t)
	ctx := context.Background()

	admin := e.client()
	adminID := admin.register("admin")
	other := e.client()
	otherAdminID := other.register("otheradmin")
	carol := e.client()
	carolID := carol.register("carol")
	for _, id := range []string{adminID, otherAdminID} {
		if err := e.st.SetAdmin(ctx, id, true); err != nil {
			t.Fatal(err)
		}
	}

	// Non-admins cannot act.
	if code, _ := carol.do("POST", "/api/admin/users/"+adminID+"/logout", nil); code != http.StatusForbidden {
		t.Fatalf("carol logout admin: %d", code)
	}

	// Invite right.
	if code, body := admin.do("PUT", "/api/admin/users/"+carolID+"/can-invite", map[string]bool{"allowed": true}); code != http.StatusOK {
		t.Fatalf("allow invites: %d %v", code, body)
	}
	if ok, _ := e.st.CanInvite(ctx, carolID); !ok {
		t.Fatal("carol should be able to invite")
	}

	// Export.
	if code, body := admin.do("GET", "/api/admin/users/"+carolID+"/export", nil); code != http.StatusOK || body["profile"] == nil {
		t.Fatalf("export: %d %v", code, body)
	}

	// Not on oneself, not on other admins.
	if code, _ := admin.do("POST", "/api/admin/users/"+adminID+"/logout", nil); code != http.StatusBadRequest {
		t.Fatalf("logout self: %d", code)
	}
	if code, _ := admin.do("POST", "/api/admin/users/"+otherAdminID+"/logout", nil); code != http.StatusForbidden {
		t.Fatalf("logout other admin: %d", code)
	}
	if code, _ := admin.do("DELETE", "/api/admin/users/"+otherAdminID, map[string]string{"password": "password-admin"}); code != http.StatusForbidden {
		t.Fatalf("delete other admin: %d", code)
	}

	// Sign out everywhere ends carol's session.
	if code, _ := admin.do("POST", "/api/admin/users/"+carolID+"/logout", nil); code != http.StatusOK {
		t.Fatalf("logout carol: %d", code)
	}
	if code, _ := carol.do("GET", "/api/auth/me", nil); code != http.StatusUnauthorized {
		t.Fatalf("carol still signed in: %d", code)
	}

	// Deleting needs the admin's own password.
	if code, _ := admin.do("DELETE", "/api/admin/users/"+carolID, map[string]string{"password": "wrong-password"}); code != http.StatusUnauthorized {
		t.Fatalf("delete with wrong password: %d", code)
	}
	if code, body := admin.do("DELETE", "/api/admin/users/"+carolID, map[string]string{"password": "password-admin"}); code != http.StatusOK {
		t.Fatalf("delete carol: %d %v", code, body)
	}
	if _, err := e.st.UserByID(ctx, carolID); err == nil {
		t.Fatal("carol still exists")
	}
	if code, _ := admin.do("DELETE", "/api/admin/users/"+carolID, map[string]string{"password": "password-admin"}); code != http.StatusNotFound {
		t.Fatalf("delete twice: %d", code)
	}
}
