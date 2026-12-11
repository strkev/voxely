import { useState, useEffect } from 'react';
import {
    useMaybeRoomContext,
    useMediaDeviceSelect,
} from '@/lib/livekit-react';
import { useSettingsStore } from '@/store/useSettingsStore';
import { logger } from '@/lib/log';

const log = logger('devices');

export interface DevicesResult {
    audioDevices: MediaDeviceInfo[];
    videoDevices: MediaDeviceInfo[];
    audioOutputDevices: MediaDeviceInfo[];
    activeAudioId: string;
    activeVideoId: string;
    activeAudioOutputId: string;
}

/** 'granted' | 'denied' | 'prompt', or 'unknown' where the browser cannot tell. */
async function permissionState(name: 'camera' | 'microphone'): Promise<PermissionState | 'unknown'> {
    try {
        return (await navigator.permissions.query({ name: name as PermissionName })).state;
    } catch {
        return 'unknown';
    }
}

/**
 * Encapsulates device enumeration logic.
 * - When inside a LiveKit Room context, delegates to `useMediaDeviceSelect`.
 * - Otherwise, falls back to `navigator.mediaDevices.enumerateDevices()`.
 *
 * Includes an `isMounted` guard so async results never set state after unmount.
 */
export function useDevices(): DevicesResult {
    const room = useMaybeRoomContext() || null;
    const { audioDeviceId, videoDeviceId, audioOutputDeviceId } = useSettingsStore();

    // LiveKit hooks (always called — rules of hooks)
    const { devices: lkAudioDevices, activeDeviceId: lkActiveAudioId } =
        useMediaDeviceSelect({ kind: 'audioinput', room: room || undefined });
    const { devices: lkVideoDevices, activeDeviceId: lkActiveVideoId } =
        useMediaDeviceSelect({ kind: 'videoinput', room: room || undefined });
    const { devices: lkAudioOutputDevices, activeDeviceId: lkActiveAudioOutputId } =
        useMediaDeviceSelect({ kind: 'audiooutput', room: room || undefined });

    // Fallback device lists (used when no room is connected)
    const [fallbackAudioDevices, setFallbackAudioDevices] = useState<MediaDeviceInfo[]>([]);
    const [fallbackVideoDevices, setFallbackVideoDevices] = useState<MediaDeviceInfo[]>([]);
    const [fallbackAudioOutputDevices, setFallbackAudioOutputDevices] = useState<MediaDeviceInfo[]>([]);

    useEffect(() => {
        if (room) return; // LiveKit manages devices when in a room

        let isMounted = true;

        const updateDevices = async () => {
            try {
                let devices = await navigator.mediaDevices.enumerateDevices();

                // Without labels the page has not been granted access yet in
                // this visit (Safari/Firefox only reveal labels after a
                // capture, even when access is remembered – then this capture
                // is silent). One combined request = one browser prompt
                // instead of two; a kind the user blocked is not asked again.
                const hasLabels = devices.some(d => d.label);
                if (!hasLabels && navigator.mediaDevices.getUserMedia) {
                    const wantAudio = devices.some(d => d.kind === 'audioinput') && (await permissionState('microphone')) !== 'denied';
                    const wantVideo = devices.some(d => d.kind === 'videoinput') && (await permissionState('camera')) !== 'denied';
                    const probe = async (c: MediaStreamConstraints) => {
                        const stream = await navigator.mediaDevices.getUserMedia(c);
                        stream.getTracks().forEach(t => t.stop());
                    };
                    if (wantAudio || wantVideo) {
                        try {
                            await probe({ audio: wantAudio, video: wantVideo });
                        } catch (e) {
                            // e.g. camera busy or one kind refused: try each on its own.
                            if (wantAudio && wantVideo) {
                                await probe({ audio: true }).catch(() => {});
                                await probe({ video: true }).catch(() => {});
                            } else {
                                log.warn('media permission denied or failed', e);
                            }
                        }
                        devices = await navigator.mediaDevices.enumerateDevices();
                    }
                }

                if (!isMounted) return; // Don't set state if unmounted

                setFallbackAudioDevices(devices.filter(d => d.kind === 'audioinput'));
                setFallbackVideoDevices(devices.filter(d => d.kind === 'videoinput'));
                setFallbackAudioOutputDevices(devices.filter(d => d.kind === 'audiooutput'));
            } catch (err) {
                log.error('Error enumerating devices:', err);
            }
        };

        updateDevices();
        navigator.mediaDevices.addEventListener('devicechange', updateDevices);

        return () => {
            isMounted = false;
            navigator.mediaDevices.removeEventListener('devicechange', updateDevices);
        };
    }, [room]);

    return {
        audioDevices: room ? lkAudioDevices : fallbackAudioDevices,
        videoDevices: room ? lkVideoDevices : fallbackVideoDevices,
        audioOutputDevices: room ? lkAudioOutputDevices : fallbackAudioOutputDevices,
        activeAudioId: room ? lkActiveAudioId : (audioDeviceId || ''),
        activeVideoId: room ? lkActiveVideoId : (videoDeviceId || ''),
        activeAudioOutputId: room ? lkActiveAudioOutputId : (audioOutputDeviceId || ''),
    };
}
