import { useEffect, useState } from 'react';
import { MediaDeviceFailure, RoomEvent } from 'livekit-client';
import { useLocalParticipant, useRoomContext } from '@/lib/livekit-react';
import { MicOff, VideoOff } from '@/lib/icons';
import { useUIStore } from '@/store/useUIStore';

type Device = 'audioinput' | 'videoinput';

const NAME: Record<Device, string> = { audioinput: 'microphone', videoinput: 'camera' };

/** Why the device did not start, and what helps. */
function explain(device: Device, failure: MediaDeviceFailure | undefined): { title: string; text: string } {
    const name = NAME[device];
    const effect = device === 'audioinput' ? 'Nobody can hear you.' : 'Nobody can see you.';
    switch (failure) {
        case MediaDeviceFailure.PermissionDenied:
            return { title: `Your ${name} is blocked`, text: `${effect} Allow the ${name} for this site in your browser or system settings, then turn it on again.` };
        case MediaDeviceFailure.NotFound:
            return { title: `No ${name} found`, text: `${effect} Connect one or choose another device, then turn it on again.` };
        case MediaDeviceFailure.DeviceInUse:
            return { title: `Your ${name} is in use`, text: `${effect} Close the other app that uses it, then turn it on again.` };
        default:
            return { title: `Your ${name} could not be started`, text: `${effect} Try again or choose another device.` };
    }
}

/**
 * Shown when the microphone or camera does not start, on joining or after a
 * click on its button. Goes away once the device works.
 */
export function MediaErrorNotice() {
    const room = useRoomContext();
    const { isMicrophoneEnabled, isCameraEnabled } = useLocalParticipant();
    const [problem, setProblem] = useState<{ device: Device; failure?: MediaDeviceFailure } | null>(null);

    useEffect(() => {
        const onError = (err: Error, kind?: MediaDeviceKind) => {
            // No kind: a screen share, usually just cancelled in the browser's picker.
            if (kind !== 'audioinput' && kind !== 'videoinput') return;
            setProblem({ device: kind, failure: MediaDeviceFailure.getFailure(err) });
        };
        room.on(RoomEvent.MediaDevicesError, onError);
        return () => {
            room.off(RoomEvent.MediaDevicesError, onError);
        };
    }, [room]);

    const working = problem?.device === 'audioinput' ? isMicrophoneEnabled : isCameraEnabled;
    useEffect(() => {
        if (problem && working) setProblem(null);
    }, [problem, working]);

    if (!problem) return null;

    const { title, text } = explain(problem.device, problem.failure);
    const Icon = problem.device === 'audioinput' ? MicOff : VideoOff;
    const openSettings = () => {
        setProblem(null);
        const ui = useUIStore.getState();
        ui.setSettingsTab('devices');
        ui.setShowSettings(true);
    };
    return (
        <div role="alert" className="pointer-events-auto w-[min(36rem,calc(100vw-2rem))] flex items-start gap-3 p-3 rounded-2xl bg-raised border border-warning-line shadow-lg animate-in">
            <Icon className="w-5 h-5 shrink-0 text-warning mt-0.5" />
            <div className="flex-1 min-w-0 text-sm text-text-main">
                <p className="font-semibold">{title}</p>
                <p className="text-text-muted mt-0.5">{text}</p>
                <div className="flex gap-2 mt-2">
                    {problem.failure !== MediaDeviceFailure.PermissionDenied && (
                        <button onClick={openSettings} className="h-8 px-3 rounded-lg text-xs font-semibold bg-primary text-white hover:bg-primary-hover">Choose device</button>
                    )}
                    <button onClick={() => setProblem(null)} className="h-8 px-3 rounded-lg text-xs font-semibold border border-line text-text-muted hover:bg-surface-2">Dismiss</button>
                </div>
            </div>
        </div>
    );
}
