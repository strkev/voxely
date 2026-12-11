import { useState, useEffect } from 'react';
import { useRoomContext } from '@/lib/livekit-react';
import { RoomEvent } from 'livekit-client';
import { Volume2 } from '@/lib/icons';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { logger } from '@/lib/log';

const log = logger('audio-start');

export function AutoStartAudio() {
    const room = useRoomContext();
    const [isAudioAllowed, setIsAudioAllowed] = useState(true);
    const [isBusy, setIsBusy] = useState(false);

    useEffect(() => {
        const handleAudioStatusChanged = (playing: boolean) => {
            log.debug('status changed, playing:', playing);
            setIsAudioAllowed(playing);
            if (playing) setIsBusy(false);
        };

        room.on(RoomEvent.AudioPlaybackStatusChanged, handleAudioStatusChanged);

        room.startAudio().then(() => {
            setIsAudioAllowed(true);
        }).catch(() => {
            log.warn('initial playback blocked');
            setIsAudioAllowed(false);
        });

        return () => {
            room.off(RoomEvent.AudioPlaybackStatusChanged, handleAudioStatusChanged);
        };
    }, [room]);

    useEffect(() => {
        if (isAudioAllowed || isBusy) return;

        const handleInteraction = async (e: Event) => {
            if (isAudioAllowed || isBusy) return;
            
            log.debug(`Interaction (${e.type}) detected, starting audio...`);
            setIsBusy(true);
            try {
                await room.startAudio();
                setIsAudioAllowed(true);
                setIsBusy(false);
            } catch (err) {
                log.error('startAudio failed:', err);
                // Allow retry after a short delay
                setTimeout(() => setIsBusy(false), 1000);
            }
        };

        const events = ['pointerdown', 'keydown'];
        events.forEach(e => window.addEventListener(e, handleInteraction, { capture: true }));

        return () => {
            events.forEach(e => window.removeEventListener(e, handleInteraction, { capture: true }));
        };
    }, [isAudioAllowed, isBusy, room]);

    if (isAudioAllowed) return null;

    return (
        // Not dismissable: any click or key press starts audio (see above).
        <Modal labelledBy="audio-required-title" backdropClassName="backdrop-blur-md" className="p-8 shadow-2xl items-center gap-6 max-w-sm text-center">
            <div className="w-20 h-20 bg-primary/10 rounded-full flex items-center justify-center animate-pulse">
                <Volume2 className="w-10 h-10 text-primary" />
            </div>
            <div>
                <h2 id="audio-required-title" className="text-2xl font-bold text-text-main mb-2">Audio Required</h2>
                <p className="text-text-muted text-sm leading-relaxed">
                    To hear others in the room, please click the button below to activate audio.
                </p>
            </div>
            <Button
                size="lg"
                className="w-full"
                disabled={isBusy}
                onClick={async (e) => {
                    e.stopPropagation();
                    if (isBusy) return;
                    setIsBusy(true);
                    try {
                        await room.startAudio();
                        setIsAudioAllowed(true);
                    } catch (err) {
                        log.error('activate failed', err);
                        setIsBusy(false);
                    }
                }}
            >
                {isBusy ? 'Activating...' : 'Activate Audio'}
            </Button>
        </Modal>
    );
}
