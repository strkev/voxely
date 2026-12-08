// Package ratelimit provides a small in-memory token-bucket limiter keyed by
// arbitrary strings (IP address, user id, user name …).
package ratelimit

import (
	"sync"
	"time"
)

type bucket struct {
	tokens float64
	last   time.Time
}

// Limiter allows `burst` events immediately and refills at `rate` per second.
type Limiter struct {
	mu      sync.Mutex
	rate    float64
	burst   float64
	buckets map[string]*bucket
	now     func() time.Time
}

// New creates a limiter allowing `events` per `per` with the given burst.
func New(events int, per time.Duration, burst int) *Limiter {
	l := &Limiter{
		rate:    float64(events) / per.Seconds(),
		burst:   float64(burst),
		buckets: make(map[string]*bucket),
		now:     time.Now,
	}
	go l.janitor(per)
	return l
}

func (l *Limiter) janitor(per time.Duration) {
	interval := max(per, time.Minute)
	t := time.NewTicker(interval)
	defer t.Stop()
	for range t.C {
		l.mu.Lock()
		now := l.now()
		for k, b := range l.buckets {
			// A bucket that has fully refilled carries no information.
			if b.tokens+now.Sub(b.last).Seconds()*l.rate >= l.burst {
				delete(l.buckets, k)
			}
		}
		l.mu.Unlock()
	}
}

func (l *Limiter) refill(key string) *bucket {
	now := l.now()
	b, ok := l.buckets[key]
	if !ok {
		b = &bucket{tokens: l.burst, last: now}
		l.buckets[key] = b
		return b
	}
	b.tokens = min(l.burst, b.tokens+now.Sub(b.last).Seconds()*l.rate)
	b.last = now
	return b
}

// Allow consumes one token for key and reports whether the event may proceed.
func (l *Limiter) Allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	b := l.refill(key)
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// Blocked reports whether key currently has no tokens, without consuming one.
func (l *Limiter) Blocked(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.refill(key).tokens < 1
}

// Penalize consumes one token without checking (e.g. after a failed login).
func (l *Limiter) Penalize(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	b := l.refill(key)
	b.tokens = max(b.tokens-1, -l.burst) // allow going negative → longer lockout
}

// Reset clears the bucket (e.g. after a successful login).
func (l *Limiter) Reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.buckets, key)
}
