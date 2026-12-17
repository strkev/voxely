package ratelimit

import (
	"testing"
	"time"
)

func TestLimiter(t *testing.T) {
	l := New(1, time.Second, 3)
	now := time.Unix(0, 0)
	l.now = func() time.Time { return now }
	for i := 0; i < 3; i++ {
		if !l.Allow("a") {
			t.Fatalf("burst event %d denied", i)
		}
	}
	if l.Allow("a") {
		t.Fatal("4th event allowed")
	}
	if !l.Allow("b") {
		t.Fatal("keys must be independent")
	}
	now = now.Add(1100 * time.Millisecond)
	if !l.Allow("a") {
		t.Fatal("refill did not happen")
	}
	l.Reset("a")
	first, second := l.Allow("a"), l.Allow("a")
	if !first || !second {
		t.Fatal("reset did not restore burst")
	}
}

func TestRefund(t *testing.T) {
	l := New(1, time.Hour, 2)
	now := time.Unix(0, 0)
	l.now = func() time.Time { return now }
	l.Refund("a") // never taken: no bucket, no extra token
	if len(l.buckets) != 0 {
		t.Fatal("refund must not create a bucket")
	}
	for i := range 5 {
		if !l.Allow("a") {
			t.Fatalf("attempt %d denied although refunded", i)
		}
		l.Refund("a")
	}
	first, second, third := l.Allow("a"), l.Allow("a"), l.Allow("a")
	if !first || !second || third {
		t.Fatal("refunds must not exceed the burst")
	}
}
