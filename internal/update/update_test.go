package update

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestNewer(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"v2.3.0", "v2.2.0", true},
		{"v2.10.0", "v2.9.9", true},
		{"v3.0.0", "v2.99.99", true},
		{"v2.2.0", "v2.2.0", false},
		{"v2.1.9", "v2.2.0", false},
		{"v2.3.0", "dev", false},
		{"", "v2.2.0", false},
		{"v2.3.0-rc1", "v2.2.0", false},
	}
	for _, c := range cases {
		if got := Newer(c.a, c.b); got != c.want {
			t.Errorf("Newer(%q, %q) = %v, want %v", c.a, c.b, got, c.want)
		}
	}
}

func TestRequest(t *testing.T) {
	dir := t.TempDir()
	unit := filepath.Join(dir, "voxely-updater.path")
	old := HelperUnit
	HelperUnit = unit
	t.Cleanup(func() { HelperUnit = old })

	c := New("strkev/voxely", "v2.2.0", filepath.Join(dir, "update"))
	c.latest = "v2.3.0"

	if err := c.Request("v2.3.0", "admin"); err == nil {
		t.Fatal("request without helper must fail")
	}
	if err := os.WriteFile(unit, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := c.Request("v2.1.0", "admin"); err == nil {
		t.Fatal("only the latest release may be requested")
	}
	if err := c.Request("v2.3.0", "admin"); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "update", "request"))
	if err != nil {
		t.Fatal(err)
	}
	var req map[string]string
	if err := json.Unmarshal(b, &req); err != nil || req["version"] != "v2.3.0" {
		t.Fatalf("request = %s", b)
	}
	if st := c.Info().Status; st == nil || st.State != "requested" || st.To != "v2.3.0" {
		t.Fatalf("status = %+v", st)
	}
	if err := c.Request("v2.3.0", "admin"); err == nil {
		t.Fatal("a second request while one is pending must fail")
	}
	// An old, stuck status does not block forever.
	stale := Status{State: "running", At: time.Now().Add(-time.Hour)}
	if err := writeJSON(filepath.Join(dir, "update", "status"), stale); err != nil {
		t.Fatal(err)
	}
	if err := c.Request("v2.3.0", "admin"); err != nil {
		t.Fatalf("stale status blocks: %v", err)
	}
	// Already up to date.
	c.current = "v2.3.0"
	if err := c.Request("v2.3.0", "admin"); err == nil {
		t.Fatal("no update when already current")
	}
}
