package validate

import "testing"

func TestUsername(t *testing.T) {
	ok := map[string]string{"Kevin": "Kevin", "  anna-b  ": "anna-b", "Jürgen M.": "Jürgen M.", "ab": "ab"}
	for in, want := range ok {
		got, valid := Username(in)
		if !valid || got != want {
			t.Errorf("Username(%q) = %q,%v want %q", in, got, valid, want)
		}
	}
	for _, in := range []string{"a", "", "a  b", "<script>", "x\u202e", "name;drop", "abcdefghijklmnopqrstuvwxyz1234567"} {
		if _, valid := Username(in); valid {
			t.Errorf("Username(%q) should be invalid", in)
		}
	}
}

func TestRoomID(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 1000; i++ {
		id := NewRoomID()
		if !RoomID(id) {
			t.Fatalf("NewRoomID produced invalid id %q", id)
		}
		if seen[id] {
			t.Fatal("duplicate room id")
		}
		seen[id] = true
	}
	for _, bad := range []string{"room-12345", "", "../../etc/passwd", "AAAAAAAAAAAAAAAAAAAAA", "AAAAAAAAAAAAAAAAAAAAA/"} {
		if RoomID(bad) {
			t.Errorf("RoomID(%q) should be false", bad)
		}
	}
}

func TestColorAndPassword(t *testing.T) {
	if c, ok := Color("#ff5a5f"); !ok || c != "#FF5A5F" {
		t.Errorf("Color normalisation failed: %q %v", c, ok)
	}
	for _, bad := range []string{"red", "#fff", "#ff5a5f;", "url(x)"} {
		if _, ok := Color(bad); ok {
			t.Errorf("Color(%q) should be invalid", bad)
		}
	}
	if Password("short") || !Password("longenough") || Password(string(make([]byte, 257))) {
		t.Error("Password length rules violated")
	}
	if !UUID("123e4567-e89b-12d3-a456-426614174000") || UUID("123E4567-E89B-12D3-A456-426614174000") {
		t.Error("UUID check wrong")
	}
}

func TestInviteCode(t *testing.T) {
	seen := map[string]bool{}
	for range 200 {
		c := NewInviteCode()
		n, ok := InviteCode(c)
		if !ok || n != c || seen[c] {
			t.Fatalf("bad or duplicate code %q", c)
		}
		seen[c] = true
	}
	if n, ok := InviteCode(" k7qm 2xpa-9drt "); !ok || n != "K7QM-2XPA-9DRT" {
		t.Fatalf("normalise: %q %v", n, ok)
	}
	for _, bad := range []string{"", "K7QM-2XPA", "K7QM-2XPA-9DR!", "K7QM-2XPA-9DRT-AAAA", "secret-code"} {
		if _, ok := InviteCode(bad); ok {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestGroupName(t *testing.T) {
	if n, ok := GroupName("  Friday Gaming  "); !ok || n != "Friday Gaming" {
		t.Errorf("GroupName trims: %q %v", n, ok)
	}
	long := "abcdefghijklmnopqrstuvwxyzäöüßab" // 32 runes
	if _, ok := GroupName(long); !ok {
		t.Error("32 characters must be allowed")
	}
	if _, ok := GroupName(long + "c"); ok {
		t.Error("33 characters must be rejected")
	}
	if _, ok := RoomName(long + long[:20]); !ok {
		t.Error("room names keep the 60-character limit")
	}
}
