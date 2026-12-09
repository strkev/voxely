//go:build js && wasm

// Command argon2 is compiled to WebAssembly (GOOS=js GOARCH=wasm, see
// web/build.sh) and runs in a Web Worker: the browser stretches passwords
// with the same Argon2id implementation the server uses, so no third-party
// JavaScript crypto is needed.
package main

import (
	"syscall/js"

	"golang.org/x/crypto/argon2"
)

func main() {
	// voxelyArgon2id(password: Uint8Array, salt: Uint8Array, time, memoryKiB, threads) → Uint8Array(32)
	js.Global().Set("voxelyArgon2id", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) != 5 {
			panic("voxelyArgon2id: 5 arguments expected")
		}
		password := make([]byte, args[0].Get("length").Int())
		js.CopyBytesToGo(password, args[0])
		salt := make([]byte, args[1].Get("length").Int())
		js.CopyBytesToGo(salt, args[1])
		t, m, p := args[2].Int(), args[3].Int(), args[4].Int()
		if t < 1 || t > 10 || m < 8*1024 || m > 256*1024 || p < 1 || p > 4 {
			panic("voxelyArgon2id: parameters out of range")
		}
		key := argon2.IDKey(password, salt, uint32(t), uint32(m), uint8(p), 32)
		out := js.Global().Get("Uint8Array").New(len(key))
		js.CopyBytesToJS(out, key)
		return out
	}))
	select {}
}
