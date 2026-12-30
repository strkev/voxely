package server_test

import "testing"

func TestHeartbeat(t *testing.T) {
	e := setup(t)
	alice, guest := e.client(), e.client()
	alice.register("alice")
	wa := alice.ws()
	room := alice.createRoom()
	wa.join(room)
	guest.guestJoin(alice.guestLink(room), "Anna")
	for _, w := range []*wsConn{wa, guest.ws()} {
		w.send("ping", nil)
		w.expect("pong")
	}
}
