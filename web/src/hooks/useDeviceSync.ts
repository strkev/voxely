import { useEffect } from 'react';
import { useRoomContext } from '@/lib/livekit-react';
import { Track, RoomEvent, type LocalTrackPublication } from 'livekit-client';
import { useSettingsStore } from '@/store/useSettingsStore';
import { resolvePreferredDevice, type InputKind } from '@/lib/devices';
import { logger } from '@/lib/log';

const log = logger('devices');

/**
 * Keeps the room's microphone, camera and speaker in line with the saved
 * preferences. Preferences are resolved against the devices that exist right
 * now (see lib/devices.ts); a missing device falls back to the system default
 * instead of failing with an `exact` constraint.
 */
export function useDeviceSync() {
    const room = useRoomContext();
    const audioDeviceId = useSettingsStore(s => s.audioDeviceId);
    const audioDeviceLabel = useSettingsStore(s => s.audioDeviceLabel);
    const videoDeviceId = useSettingsStore(s => s.videoDeviceId);
    const videoDeviceLabel = useSettingsStore(s => s.videoDeviceLabel);
    const audioOutputDeviceId = useSettingsStore(s => s.audioOutputDeviceId);
    const audioOutputDeviceLabel = useSettingsStore(s => s.audioOutputDeviceLabel);

    useEffect(() => {
        const inputs: { kind: InputKind; source: Track.Source; id: string | null; label: string | null; heal: (id: string) => void }[] = [
            {
                kind: 'audioinput', source: Track.Source.Microphone, id: audioDeviceId, label: audioDeviceLabel,
                heal: id => useSettingsStore.getState().setAudioDeviceId(id, audioDeviceLabel),
            },
            {
                kind: 'videoinput', source: Track.Source.Camera, id: videoDeviceId, label: videoDeviceLabel,
                heal: id => useSettingsStore.getState().setVideoDeviceId(id, videoDeviceLabel),
            },
        ];
        let alive = true;

        const sync = async (only?: Track.Source) => {
            for (const p of inputs) {
                if (only && only !== p.source) continue;
                const resolved = await resolvePreferredDevice(p.kind, p.id, p.label);
                if (!alive) return;
                // The browser rotated the id but the device is still there: remember the new id.
                if (resolved && p.id && resolved !== p.id) p.heal(resolved);

                const hasTrack = !!room.localParticipant.getTrackPublication(p.source)?.track;
                const active = room.getActiveDevice(p.kind);
                try {
                    if (resolved) {
                        if (resolved !== active) await room.switchActiveDevice(p.kind, resolved);
                    } else if (hasTrack && active && active !== 'default') {
                        // Preference cleared or device gone: back to the system default.
                        await room.switchActiveDevice(p.kind, 'default', false);
                    }
                } catch (err) {
                    log.warn(`could not switch ${p.kind}, using system default`, err);
                }
            }
        };

        void sync();
        const onPublished = (pub: LocalTrackPublication) => {
            if (pub.source === Track.Source.Microphone || pub.source === Track.Source.Camera) void sync(pub.source);
        };
        const onDevicesChanged = () => void sync();
        room.localParticipant.on('localTrackPublished', onPublished);
        room.on(RoomEvent.MediaDevicesChanged, onDevicesChanged);
        return () => {
            alive = false;
            room.localParticipant.off('localTrackPublished', onPublished);
            room.off(RoomEvent.MediaDevicesChanged, onDevicesChanged);
        };
    }, [room, audioDeviceId, audioDeviceLabel, videoDeviceId, videoDeviceLabel]);

    useEffect(() => {
        const isSafariBased = (/Safari/i.test(navigator.userAgent) && !/Chrome/i.test(navigator.userAgent)) || /iPhone|iPad|iPod/i.test(navigator.userAgent);
        const supportsOutputSwitching = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype && !isSafariBased;
        if (!supportsOutputSwitching) return;

        let alive = true;
        void (async () => {
            const resolved = await resolvePreferredDevice('audiooutput', audioOutputDeviceId, audioOutputDeviceLabel);
            if (!alive) return;
            const target = resolved ?? 'default';
            if (room.getActiveDevice('audiooutput') === target) return;
            try {
                await room.switchActiveDevice('audiooutput', target);
            } catch (err) {
                log.warn('could not switch audio output', err);
            }
        })();
        return () => {
            alive = false;
        };
    }, [room, audioOutputDeviceId, audioOutputDeviceLabel]);

    return null;
}
