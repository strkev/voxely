/**
 * RNNoise in the audio thread (AudioWorklet), 10 ms frames at 48 kHz.
 *
 * Runs in its own bundle (see build.sh): the worklet scope has no window, so
 * the RNNoise WebAssembly module (extracted from @shiguredo/rnnoise-wasm at
 * build time) is instantiated here directly; it only needs three imports.
 * The main thread sends the module's bytes and waits for "ready".
 */

export {};

// Minimal AudioWorklet scope types (not part of TypeScript's DOM lib).
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
    readonly port: MessagePort;
}

type RnnoiseExports = {
    memory: WebAssembly.Memory;
    __wasm_call_ctors(): void;
    emscripten_stack_init(): void;
    malloc(size: number): number;
    free(ptr: number): void;
    rnnoise_get_frame_size(): number;
    rnnoise_create(model: number): number;
    rnnoise_destroy(state: number): void;
    rnnoise_process_frame(state: number, out: number, input: number): number;
};

/** RNNoise works on int16-range samples. */
const SCALE = 32768;

class RnnoiseProcessor extends AudioWorkletProcessor {
    private wasm: RnnoiseExports | null = null;
    private state = 0;
    private inPtr = 0;
    private outPtr = 0;
    private frameSize = 480;
    private frame = new Float32Array(480);
    private filled = 0;
    // Output ring: one frame of lead is enough, input and output run at the same rate.
    private ring = new Float32Array(4096);
    private readAt = 0;
    private writeAt = 0;
    private queued = 0;
    private stopped = false;

    constructor() {
        super();
        this.port.onmessage = (e: MessageEvent<{ wasm?: ArrayBuffer; stop?: true }>) => {
            if (e.data.stop) this.stop();
            else if (e.data.wasm) void this.start(e.data.wasm);
        };
    }

    private async start(bytes: ArrayBuffer) {
        try {
            let memory: WebAssembly.Memory | null = null;
            const imports = {
                env: {
                    __assert_fail: () => { throw new Error('rnnoise: assertion failed'); },
                    emscripten_resize_heap: (size: number) => {
                        const m = memory!;
                        try {
                            m.grow(Math.ceil((size - m.buffer.byteLength) / 65536));
                            return 1;
                        } catch {
                            return 0;
                        }
                    },
                },
                wasi_snapshot_preview1: {
                    // Only diagnostics are written; report them as written so libc does not retry.
                    fd_write: (_fd: number, iov: number, iovcnt: number, written: number) => {
                        const view = new DataView(memory!.buffer);
                        let n = 0;
                        for (let i = 0; i < iovcnt; i++) n += view.getUint32(iov + i * 8 + 4, true);
                        view.setUint32(written, n, true);
                        return 0;
                    },
                },
            };
            const { instance } = await WebAssembly.instantiate(bytes, imports);
            const wasm = instance.exports as unknown as RnnoiseExports;
            memory = wasm.memory;
            wasm.emscripten_stack_init();
            wasm.__wasm_call_ctors();
            if (this.stopped) return;
            this.frameSize = wasm.rnnoise_get_frame_size();
            this.frame = new Float32Array(this.frameSize);
            this.state = wasm.rnnoise_create(0);
            this.inPtr = wasm.malloc(this.frameSize * 4);
            this.outPtr = wasm.malloc(this.frameSize * 4);
            if (!this.state || !this.inPtr || !this.outPtr) throw new Error('rnnoise: out of memory');
            this.wasm = wasm;
            // Lead of one frame: RNNoise needs a full frame before it outputs anything.
            this.queued = this.writeAt = this.frameSize;
            this.port.postMessage({ ready: true, sampleRate });
        } catch (err) {
            this.port.postMessage({ error: String(err) });
        }
    }

    private stop() {
        this.stopped = true;
        const wasm = this.wasm;
        this.wasm = null;
        if (!wasm) return;
        wasm.rnnoise_destroy(this.state);
        wasm.free(this.inPtr);
        wasm.free(this.outPtr);
    }

    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
        if (this.stopped) return false;
        const input = inputs[0]?.[0];
        const output = outputs[0][0];
        const wasm = this.wasm;
        if (!wasm) return true; // not ready yet: silence

        const size = this.frameSize;
        if (input) {
            for (let i = 0; i < input.length; i++) {
                this.frame[this.filled++] = input[i] * SCALE;
                if (this.filled < size) continue;
                this.filled = 0;
                // The memory can grow: always take a fresh view.
                const heap = new Float32Array(wasm.memory.buffer);
                heap.set(this.frame, this.inPtr >> 2);
                wasm.rnnoise_process_frame(this.state, this.outPtr, this.inPtr);
                const out = heap.subarray(this.outPtr >> 2, (this.outPtr >> 2) + size);
                for (let j = 0; j < size && this.queued < this.ring.length; j++) {
                    this.ring[this.writeAt] = out[j] / SCALE;
                    this.writeAt = (this.writeAt + 1) % this.ring.length;
                    this.queued++;
                }
            }
        }
        for (let i = 0; i < output.length; i++) {
            if (this.queued === 0) {
                output[i] = 0;
                continue;
            }
            output[i] = this.ring[this.readAt];
            this.readAt = (this.readAt + 1) % this.ring.length;
            this.queued--;
        }
        return true;
    }
}

registerProcessor('voxely-rnnoise', RnnoiseProcessor);
