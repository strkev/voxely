package server_test

import (
	"net/http"
	"sync"
	"testing"
)

// Parallel guesses must not get past the limit of 5 attempts per account
// while the first ones are still being verified.
func TestParallelLoginGuesses(t *testing.T) {
	e := setup(t)
	if code, _ := e.client().do("POST", "/api/auth/register", map[string]string{"name": "victim", "password": "correct-password"}); code != http.StatusCreated {
		t.Fatalf("register: %d", code)
	}
	var (
		wg      sync.WaitGroup
		mu      sync.Mutex
		checked int
	)
	for range 30 {
		wg.Go(func() {
			code, _ := e.client().do("POST", "/api/auth/login", map[string]string{"name": "victim", "password": "wrong-password"})
			mu.Lock()
			defer mu.Unlock()
			if code == http.StatusUnauthorized {
				checked++
			}
		})
	}
	wg.Wait()
	if checked != 5 {
		t.Fatalf("%d guesses were checked, want 5", checked)
	}
}

// Correct passwords do not use up the limits.
func TestLoginDoesNotLockOut(t *testing.T) {
	e := setup(t)
	creds := map[string]string{"name": "regular", "password": "correct-password"}
	if code, _ := e.client().do("POST", "/api/auth/register", creds); code != http.StatusCreated {
		t.Fatalf("register: %d", code)
	}
	for i := range 15 {
		if code, _ := e.client().do("POST", "/api/auth/login", creds); code != http.StatusOK {
			t.Fatalf("login %d: %d", i+1, code)
		}
	}
}
