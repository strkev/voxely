// Classic Web Worker that stretches passwords with Argon2id (Go/WebAssembly,
// built from wasm/argon2/main.go). Copied by build.sh next to argon2.wasm and
// Go's wasm_exec.js into a content-hashed directory.
/* global Go, voxelyArgon2id */
'use strict';
importScripts('wasm_exec.js');

let ready = null;
function init() {
  if (!ready) {
    ready = (async () => {
      const go = new Go();
      const { instance } = await WebAssembly.instantiateStreaming(fetch('argon2.wasm'), go.importObject);
      go.run(instance); // registers voxelyArgon2id synchronously, then idles
    })();
  }
  return ready;
}

self.onmessage = async (e) => {
  const { id, password, salt, time, memory, threads } = e.data;
  try {
    await init();
    const key = voxelyArgon2id(password, salt, time, memory, threads);
    self.postMessage({ id, key }, [key.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
