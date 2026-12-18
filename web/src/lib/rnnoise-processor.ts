/**
 * RNNoise noise suppression for a microphone stream.
 *
 * The work happens in an AudioWorklet (src/worklets/rnnoise.worklet.ts): in
 * the audio thread, in RNNoise's own 10 ms frames, so it adds about 10 ms of
 * delay and keeps running smoothly while the page is busy. The WebAssembly
 * module is loaded only when RNNoise is chosen (2.8 MB, cached for good).
 */

/** Replaced at build time (build.sh): folder named after the content hash. */
declare const __RNNOISE_DIR__: string;

let wasmBytes: Promise<ArrayBuffer> | null = null;

function loadWasm(): Promise<ArrayBuffer> {
    wasmBytes ??= fetch(`${__RNNOISE_DIR__}/rnnoise.wasm`).then(r => {
        if (!r.ok) throw new Error(`rnnoise.wasm: HTTP ${r.status}`);
        return r.arrayBuffer();
    });
    wasmBytes.catch(() => { wasmBytes = null; });
    return wasmBytes;
}

export class NoiseSuppressionProcessor {
    private audioCtx: AudioContext | null = null;
    private sourceNode: MediaStreamAudioSourceNode | null = null;
    private destNode: MediaStreamAudioDestinationNode | null = null;
    private node: AudioWorkletNode | null = null;

    /** Returns a new stream with the noise suppressed. */
    async process(stream: MediaStream): Promise<MediaStream> {
        this.destroy();
        // RNNoise is made for 48 kHz.
        const ctx = new AudioContext({ sampleRate: 48000 });
        this.audioCtx = ctx;
        const [bytes] = await Promise.all([loadWasm(), ctx.audioWorklet.addModule(`${__RNNOISE_DIR__}/worklet.js`)]);
        if (this.audioCtx !== ctx) throw new Error('rnnoise: stopped while loading');

        const node = new AudioWorkletNode(ctx, 'voxely-rnnoise', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            channelCount: 1,
            channelCountMode: 'explicit',
        });
        this.node = node;
        await new Promise<void>((resolve, reject) => {
            node.port.onmessage = (e: MessageEvent<{ ready?: true; error?: string }>) => {
                if (e.data.ready) resolve();
                else if (e.data.error) reject(new Error(e.data.error));
            };
            // A copy: the bytes stay cached here for the next start.
            node.port.postMessage({ wasm: bytes.slice(0) });
        });
        if (this.audioCtx !== ctx) throw new Error('rnnoise: stopped while loading');

        this.sourceNode = ctx.createMediaStreamSource(stream);
        this.destNode = ctx.createMediaStreamDestination();
        this.sourceNode.connect(node);
        node.connect(this.destNode);
        return this.destNode.stream;
    }

    /** Releases everything, also while still loading. */
    destroy(): void {
        this.node?.port.postMessage({ stop: true });
        this.node?.disconnect();
        this.node = null;
        this.sourceNode?.disconnect();
        this.sourceNode = null;
        this.destNode?.disconnect();
        this.destNode = null;
        this.audioCtx?.close().catch(() => { });
        this.audioCtx = null;
    }
}
