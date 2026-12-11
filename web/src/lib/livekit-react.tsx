/**
 * Thin Preact bindings for livekit-client – replaces @livekit/components-react
 * for exactly the parts Voxely uses. The rendered DOM keeps the original
 * `lk-*` class names and `data-lk-*` attributes so the existing styling
 * (livekit-components.css + our overrides) applies unchanged.
 *
 * Chat and data-channel payloads are end-to-end encrypted with the room key
 * from the RoomKeyManager (see lib/e2ee/room-keys.ts) before they reach
 * LiveKit; anything that does not decrypt is dropped.
 *
 * The code lives in lib/livekit/; this module only re-exports it.
 */

export { KeyManagerProvider, useKeyManager, useMaybeRoomContext, useRoomContext } from './livekit/context';
export * from './livekit/LiveKitRoom';
export * from './livekit/hooks';
export * from './livekit/media';
export * from './livekit/data';
