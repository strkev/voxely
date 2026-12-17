package server_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/strkev/voxely/internal/config"
	"github.com/strkev/voxely/internal/server"
)

// The media server gets the path, query and Host it needs, but neither the
// session cookie nor a client address the client made up.
func TestRTCProxyHeaders(t *testing.T) {
	var got *http.Request
	lk := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got = r }))
	defer lk.Close()

	for _, tc := range []struct {
		name       string
		trustProxy bool
		want       string
	}{
		{"direct", false, "192.0.2.1"},
		{"behind nginx", true, "198.51.100.7"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got = nil
			cfg := &config.Config{Env: "development", LiveKitInternalURL: lk.URL, TrustProxy: tc.trustProxy}
			h := server.New(cfg, nil, nil, http.Dir(t.TempDir())).Handler()
			r := httptest.NewRequest("GET", "http://voxely.test/rtc/validate?access_token=abc", nil)
			r.RemoteAddr = "192.0.2.1:1234"
			r.Header.Set("Cookie", "session=secret")
			r.Header.Set("X-Forwarded-For", "203.0.113.9, 198.51.100.7")
			h.ServeHTTP(httptest.NewRecorder(), r)
			if got == nil {
				t.Fatal("request did not reach LiveKit")
			}
			if c := got.Header.Get("Cookie"); c != "" {
				t.Errorf("cookie forwarded: %q", c)
			}
			if f := got.Header.Get("X-Forwarded-For"); f != tc.want {
				t.Errorf("X-Forwarded-For = %q, want %q", f, tc.want)
			}
			if got.Host != "voxely.test" || got.URL.Path != "/rtc/validate" || got.URL.RawQuery != "access_token=abc" {
				t.Errorf("forwarded as %s %s", got.Host, got.URL)
			}
		})
	}
}
