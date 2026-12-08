import { useEffect, useRef } from 'react';
import { useRoomContext } from '@/lib/livekit-react';
import { Track, LocalTrackPublication } from 'livekit-client';
import type { BackgroundProcessorWrapper } from '@livekit/track-processors';
import { useSettingsStore } from '@/store/useSettingsStore';

export function useVirtualBackground() {
    const room = useRoomContext();
    const bgOption = useSettingsStore(s => s.virtualBackground);
    const bgImage = useSettingsStore(s => s.virtualBackgroundImage);
    const blurRadius = useSettingsStore(s => s.blurRadius);
    
    const processorRef = useRef<BackgroundProcessorWrapper | null>(null);
    const lastTrackSidRef = useRef<string | undefined>(undefined);

    useEffect(() => {
        const localP = room.localParticipant;

        const applyBackground = async () => {
            const camPub = Array.from(localP.videoTrackPublications.values()).find(
                (p) => p.source === Track.Source.Camera && p.track
            );
            const camTrack = camPub?.videoTrack;

            if (!camTrack || camTrack.mediaStreamTrack.readyState !== 'live') {
                if (lastTrackSidRef.current !== undefined) {
                    console.log('[VirtualBackground] Track gone or not live, resetting state');
                    lastTrackSidRef.current = undefined;
                }
                return;
            }

            if (!camTrack.dimensions) {
                console.log('[VirtualBackground] Waiting for track dimensions...');
                setTimeout(applyBackground, 300);
                return;
            }

            try {
                if (lastTrackSidRef.current !== camTrack.sid) {
                    console.log('[VirtualBackground] Track changed. Recreating processor for:', camTrack.sid);

                    if (processorRef.current) {
                        try {
                            await processorRef.current.destroy();
                        } catch (e) {
                            console.warn('[VirtualBackground] Error destroying old processor:', e);
                        }
                        processorRef.current = null;
                    }

                    const { BackgroundProcessor } = await import('@livekit/track-processors');
                    processorRef.current = BackgroundProcessor({
                        mode: 'disabled',
                        // Self-hosted MediaPipe assets (no CDN – required by our CSP).
                        assetPaths: {
                            tasksVisionFileSet: '/vendor/mediapipe-0.10.14/wasm',
                            modelAssetPath: '/vendor/mediapipe-0.10.14/models/selfie_segmenter.tflite',
                        },
                    });

                    await camTrack.setProcessor(processorRef.current);
                    lastTrackSidRef.current = camTrack.sid;
                }

                if (!processorRef.current) return;

                if (bgOption === 'none') {
                    await processorRef.current.switchTo({ mode: 'disabled' });
                } else if (bgOption === 'blur') {
                    await processorRef.current.switchTo({ mode: 'background-blur', blurRadius });
                } else if (bgOption === 'image' && bgImage) {
                    await processorRef.current.switchTo({ mode: 'virtual-background', imagePath: bgImage });
                }
            } catch (err) {
                console.error('[VirtualBackground] Failed to apply:', err);
                lastTrackSidRef.current = undefined;
            }
        };

        applyBackground();

        const handleTrackPublished = (pub: LocalTrackPublication) => {
            if (pub.source === Track.Source.Camera) {
                setTimeout(applyBackground, 1200);
            }
        };

        localP.on('localTrackPublished', handleTrackPublished);

        return () => {
            localP.off('localTrackPublished', handleTrackPublished);
        };
    }, [room, bgOption, bgImage, blurRadius]);

    useEffect(() => {
        return () => {
            if (processorRef.current) {
                console.log('[VirtualBackground] Cleaning up processor on unmount');
                processorRef.current.destroy().catch(() => { });
                processorRef.current = null;
                lastTrackSidRef.current = undefined;
            }
        };
    }, []);

}
