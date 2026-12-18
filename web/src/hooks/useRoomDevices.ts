import { useMediaDeviceSelect } from '@/lib/livekit-react';
import type { DevicesResult } from '@/hooks/useDevices';

/** Devices as the call sees them, with the ones it really uses (see DevicesSource). */
export function useRoomDevices(): DevicesResult {
    const audio = useMediaDeviceSelect({ kind: 'audioinput' });
    const video = useMediaDeviceSelect({ kind: 'videoinput' });
    const output = useMediaDeviceSelect({ kind: 'audiooutput' });
    return {
        audioDevices: audio.devices,
        videoDevices: video.devices,
        audioOutputDevices: output.devices,
        activeAudioId: audio.activeDeviceId,
        activeVideoId: video.activeDeviceId,
        activeAudioOutputId: output.activeDeviceId,
    };
}
