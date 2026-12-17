package server

import (
	"net/http/httptest"
	"testing"

	"github.com/strkev/voxely/internal/config"
)

func TestRateKey(t *testing.T) {
	s := &Server{cfg: &config.Config{}}
	key := func(remote string) string {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = remote
		return s.rateKey(r)
	}
	if a, b := key("[2001:db8:1:2::1]:1000"), key("[2001:db8:1:2:aaaa::9]:2000"); a != b {
		t.Errorf("addresses in one /64 must share a budget: %q, %q", a, b)
	}
	if key("[2001:db8:1:2::1]:1") == key("[2001:db8:1:3::1]:1") {
		t.Error("different /64 networks must not share a budget")
	}
	if key("192.0.2.1:1") == key("192.0.2.2:1") {
		t.Error("IPv4 addresses must be counted one by one")
	}
	if key("[::ffff:192.0.2.1]:1") != key("192.0.2.1:1") {
		t.Error("an IPv4-mapped address is the IPv4 address")
	}
}
