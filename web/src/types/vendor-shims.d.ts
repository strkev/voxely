/**
 * Type shims for transitive type-only dependencies of the vendored packages.
 * Only the runtime bundles of livekit-client & co. are vendored; these modules
 * are referenced by their .d.ts files but never imported at runtime by us.
 */
declare module 'typed-emitter' {
    export type EventMap = { [key: string]: (...args: any[]) => void }; // eslint-disable-line @typescript-eslint/no-explicit-any
    interface TypedEventEmitter<Events extends EventMap> {
        addListener<E extends keyof Events>(event: E, listener: Events[E]): this;
        on<E extends keyof Events>(event: E, listener: Events[E]): this;
        once<E extends keyof Events>(event: E, listener: Events[E]): this;
        prependListener<E extends keyof Events>(event: E, listener: Events[E]): this;
        off<E extends keyof Events>(event: E, listener: Events[E]): this;
        removeListener<E extends keyof Events>(event: E, listener: Events[E]): this;
        removeAllListeners<E extends keyof Events>(event?: E): this;
        emit<E extends keyof Events>(event: E, ...args: Parameters<Events[E]>): boolean;
        listenerCount<E extends keyof Events>(event: E): number;
        listeners<E extends keyof Events>(event: E): Events[E][];
        setMaxListeners(n: number): this;
        getMaxListeners(): number;
    }
    export default TypedEventEmitter;
}
declare module '@livekit/protocol';
declare module '@livekit/mutex';
declare module '@livekit/throws-transformer/throws';
declare module 'jose';
declare module 'loglevel';
declare module 'sdp-transform';
declare module 'vitest';
declare module 'webrtc-adapter';
