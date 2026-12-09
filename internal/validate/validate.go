// Package validate contains strict allow-list validation for all user input.
//
// Voxely never interprets user input as HTML: the frontend renders every
// string as text. Validation therefore focuses on shape and length rather
// than "sanitising" markup.
package validate

import (
	"crypto/rand"
	"encoding/base64"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	uuidRE   = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	roomIDRE = regexp.MustCompile(`^[A-Za-z0-9_-]{22}$`)
	colorRE  = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)
)

// UUID reports whether s is a lower-case canonical UUID.
func UUID(s string) bool { return uuidRE.MatchString(s) }

// RoomID reports whether s is a 128-bit base64url room id.
func RoomID(s string) bool { return roomIDRE.MatchString(s) }

// NewRoomID returns a fresh unguessable room id (128 bit, base64url).
func NewRoomID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err) // crypto/rand never fails on supported platforms
	}
	return base64.RawURLEncoding.EncodeToString(b[:])
}

// Color normalises and validates a #RRGGBB colour.
func Color(s string) (string, bool) {
	if !colorRE.MatchString(s) {
		return "", false
	}
	return strings.ToUpper(s), true
}

// Username validates a display/login name: 2–32 characters, letters, digits,
// spaces and . _ - only, no leading/trailing or double spaces.
func Username(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	n := utf8.RuneCountInString(s)
	if n < 2 || n > 32 || strings.Contains(s, "  ") {
		return "", false
	}
	for _, r := range s {
		switch {
		case unicode.IsLetter(r), unicode.IsDigit(r):
		case r == ' ', r == '.', r == '_', r == '-':
		default:
			return "", false
		}
	}
	return s, true
}

// Password checks length limits (the upper bound keeps hashing cost bounded).
func Password(s string) bool {
	n := utf8.RuneCountInString(s)
	return n >= 8 && len(s) <= 256
}

// MaxGroupNameLen keeps group names short enough for the room's top bar.
const MaxGroupNameLen = 32

// GroupName validates a group name (may be empty; callers require one).
func GroupName(raw string) (string, bool) {
	return name(raw, MaxGroupNameLen)
}

// RoomName validates an optional human readable room name.
func RoomName(raw string) (string, bool) {
	return name(raw, 60)
}

func name(raw string, maxLen int) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", true
	}
	if utf8.RuneCountInString(s) > maxLen {
		return "", false
	}
	for _, r := range s {
		if unicode.IsControl(r) {
			return "", false
		}
	}
	return s, true
}

// inviteAlphabet has no look-alikes (0/O, 1/I/L) – codes are read aloud and typed.
const inviteAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

var inviteRE = regexp.MustCompile(`^[A-Z2-9]{12}$`)

// NewInviteCode returns a random user invite code like "K7QM-2XPA-9DRT" (~59 bit).
func NewInviteCode() string {
	b := make([]byte, 12)
	buf := make([]byte, 1)
	for i := 0; i < len(b); {
		_, _ = rand.Read(buf)
		// rejection sampling: 248 = 8*31, so every character is equally likely
		if buf[0] < 248 {
			b[i] = inviteAlphabet[int(buf[0])%len(inviteAlphabet)]
			i++
		}
	}
	return string(b[:4]) + "-" + string(b[4:8]) + "-" + string(b[8:])
}

// InviteCode normalises user input ("k7qm 2xpa-9drt") to the stored form, or
// reports false if it cannot be a user invite code.
func InviteCode(raw string) (string, bool) {
	s := strings.ToUpper(strings.NewReplacer("-", "", " ", "").Replace(strings.TrimSpace(raw)))
	if !inviteRE.MatchString(s) {
		return "", false
	}
	return s[:4] + "-" + s[4:8] + "-" + s[8:], true
}
