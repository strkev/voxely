import { useEffect } from 'react';
import { RemoteAudioTrack, RoomEvent, Track } from 'livekit-client';
import { useRoomContext } from '@/lib/livekit-react';
import { useSettingsStore } from '@/store/useSettingsStore';
import { SPATIAL_AUDIO_SUPPORTED } from '@/lib/audio-playback';
import { logger } from '@/lib/log';

const log = logger('spatial-audio');

/** How far to the side a voice at the edge of the grid goes (1 = one ear only). */
const MAX_PAN = 0.75;

/** LiveKit keeps these private; both are needed to insert nodes without side effects. */
type TrackInternals = { audioContext?: AudioContext; gainNode?: GainNode; elementVolume?: number };

const panners = new WeakMap<RemoteAudioTrack, StereoPannerNode>();

/** Puts a panner into the track's playback, once; it stays for the track's life. */
function pannerOf(track: RemoteAudioTrack): StereoPannerNode | undefined {
    const internals = track as unknown as TrackInternals;
    const ctx = internals.audioContext;
    const existing = panners.get(track);
    if (!ctx || existing?.context === ctx) return existing;
    const panner = ctx.createStereoPanner();
    // A voice is one point in the room. Mono in also makes the centre exactly
    // as loud as without a panner, together with the gain behind it.
    panner.channelCount = 1;
    panner.channelCountMode = 'explicit';
    const makeup = ctx.createGain();
    makeup.gain.value = Math.SQRT2;
    track.setWebAudioPlugins([panner, makeup]);
    // LiveKit rebuilds its volume node here and forgets a volume of 0: someone
    // muted must not be heard for a moment.
    if (internals.elementVolume === 0 && internals.gainNode) internals.gainNode.gain.value = 0;
    panners.set(track, panner);
    return panner;
}

/** Where each person's tile is, from -1 (left edge) to 1 (right edge). */
function tilePositions(): Map<string, number> {
    const out = new Map<string, number>();
    const stage = document.querySelector<HTMLElement>('[data-tile-stage]')?.getBoundingClientRect();
    // Minimised or one tile in full screen: everyone stays where they were.
    if (!stage?.width || document.fullscreenElement) return out;
    document.querySelectorAll<HTMLElement>('[data-tile-stage] [data-tile-person]').forEach(tile => {
        const r = tile.getBoundingClientRect();
        const x = (r.left + r.width / 2 - stage.left - stage.width / 2) / (stage.width / 2);
        out.set(tile.dataset.tilePerson!, Math.max(-1, Math.min(1, x)));
    });
    return out;
}

/**
 * Spatial audio: voices come from where people's tiles are on screen. Only
 * microphones; shared audio (music, films) keeps its own stereo sound.
 */
export function useSpatialAudio() {
    const room = useRoomContext();
    const enabled = useSettingsStore(s => s.spatialAudio) && SPATIAL_AUDIO_SUPPORTED;

    useEffect(() => {
        if (!enabled) return;
        const voices = () => [...room.remoteParticipants.values()].flatMap(p => {
            const track = p.getTrackPublication(Track.Source.Microphone)?.track;
            return track instanceof RemoteAudioTrack ? [{ id: p.identity, track }] : [];
        });
        const move = (panner: StereoPannerNode, pan: number) => panner.pan.setTargetAtTime(pan, panner.context.currentTime, 0.1);
        const place = () => {
            const positions = tilePositions();
            for (const { id, track } of voices()) {
                try {
                    const panner = pannerOf(track);
                    const x = positions.get(id);
                    if (panner && x !== undefined) move(panner, x * MAX_PAN);
                } catch (err) {
                    log.warn('could not place voice', err);
                }
            }
        };
        // Tiles move when people join or leave, get pinned, the window or a
        // sidebar changes size, or the call is minimised: watch exactly that.
        let frame = 0;
        const later = () => {
            if (!frame) frame = requestAnimationFrame(() => { frame = 0; place(); });
        };
        const root = document.querySelector('[data-tile-root]');
        const sizes = new ResizeObserver(later);
        const observeTiles = () => {
            sizes.disconnect();
            if (root) sizes.observe(root);
            document.querySelectorAll('[data-tile-stage], [data-tile-person]').forEach(el => sizes.observe(el));
        };
        const layout = new MutationObserver(() => {
            observeTiles();
            later();
        });
        if (root) layout.observe(root, { childList: true, subtree: true });
        observeTiles();
        place();
        room.on(RoomEvent.TrackSubscribed, later);
        // A new AudioContext rebuilds the playback: put the panners back in.
        room.on(RoomEvent.AudioPlaybackStatusChanged, later);
        document.addEventListener('fullscreenchange', later);
        return () => {
            cancelAnimationFrame(frame);
            sizes.disconnect();
            layout.disconnect();
            room.off(RoomEvent.TrackSubscribed, later);
            room.off(RoomEvent.AudioPlaybackStatusChanged, later);
            document.removeEventListener('fullscreenchange', later);
            // Switched off: everyone back to the middle.
            for (const { track } of voices()) {
                const panner = panners.get(track);
                if (panner) move(panner, 0);
            }
        };
    }, [room, enabled]);
}
