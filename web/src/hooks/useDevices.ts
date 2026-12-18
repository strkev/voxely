import { useState, useEffect, useContext, createContext } from 'react';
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
 * Devices from the browser, outside a call. No LiveKit here: this runs on
 * every page, and the call library is only loaded with the room
 * (see useRoomDevices, provided by the room through DevicesSource).
 */
function useBrowserDevices(): DevicesResult {
    const { audioDeviceId, videoDeviceId, audioOutputDeviceId } = useSettingsStore();

    // Fallback device lists (used when no room is connected)
    const [fallbackAudioDevices, setFallbackAudioDevices] = useState<MediaDeviceInfo[]>([]);
    const [fallbackVideoDevices, setFallbackVideoDevices] = useState<MediaDeviceInfo[]>([]);
    const [fallbackAudioOutputDevices, setFallbackAudioOutputDevices] = useState<MediaDeviceInfo[]>([]);

    useEffect(() => {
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
    }, []);

    return {
        audioDevices: fallbackAudioDevices,
        videoDevices: fallbackVideoDevices,
        audioOutputDevices: fallbackAudioOutputDevices,
        activeAudioId: audioDeviceId || '',
        activeVideoId: videoDeviceId || '',
        activeAudioOutputId: audioOutputDeviceId || '',
    };
}

/** Where the device lists come from: the browser, or the call inside a room. */
export const DevicesSource = createContext<() => DevicesResult>(useBrowserDevices);

/** Microphones, cameras and speakers, with the ones in use. */
export function useDevices(): DevicesResult {
    return useContext(DevicesSource)();
}
