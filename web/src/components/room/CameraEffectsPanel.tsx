import React, { useEffect, useRef } from 'react';
import { useLocalParticipant, useTrackToggle } from '@/lib/livekit-react';
import { Track } from 'livekit-client';
import { RightPanel } from '@/components/room/RightPanel';
import { SettingsSlider } from '@/components/ui/SettingsSlider';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useUIStore } from '@/store/useUIStore';
import { resizeImage } from '@/lib/image';
import { CircleSlash, ImageIcon, MonitorPlay, Upload, Trash2, Video, VideoOff, Loader2 } from '@/lib/icons';
import { logger } from '@/lib/log';

const log = logger('camera-effects');

const EFFECTS = [
    { id: 'none', label: 'None', icon: CircleSlash },
    { id: 'blur', label: 'Blur', icon: MonitorPlay },
    { id: 'image', label: 'Image', icon: ImageIcon },
] as const;

/** Your own camera as others see it (effects included). */
function CameraPreview() {
    const { cameraTrack, isCameraEnabled } = useLocalParticipant();
    const { toggle, pending } = useTrackToggle({ source: Track.Source.Camera });
    const ref = useRef<HTMLVideoElement>(null);
    const track = isCameraEnabled ? cameraTrack?.track : undefined;

    useEffect(() => {
        const el = ref.current;
        if (!el || !track) return;
        track.attach(el);
        return () => {
            track.detach(el);
        };
    }, [track]);

    return (
        <div className="relative aspect-video rounded-2xl overflow-hidden bg-surface-3 border border-line-subtle">
            {track ? (
                <video ref={ref} autoPlay playsInline muted className="absolute inset-0 w-full h-full object-cover -scale-x-100" />
            ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-text-muted">
                    <VideoOff className="w-6 h-6" />
                    <button
                        type="button"
                        onClick={() => toggle(true)}
                        disabled={pending}
                        className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold shadow-sm hover:bg-primary-hover transition-colors disabled:opacity-60"
                    >
                        {pending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Video className="w-4 h-4" />}
                        Turn on camera
                    </button>
                </div>
            )}
        </div>
    );
}

/** Background effects with a live preview, in the room's right-hand panel. */
export function CameraEffectsPanel() {
    const open = useUIStore(s => s.effectsOpen);
    const setOpen = useUIStore(s => s.setEffectsOpen);
    const {
        virtualBackground, virtualBackgroundImage, blurRadius,
        setVirtualBackground, setVirtualBackgroundImage, setBlurRadius,
    } = useSettingsStore();
    const fileInputRef = useRef<HTMLInputElement>(null);

    if (!open) return null;

    const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.currentTarget.files?.[0];
        if (!file) return;
        try {
            setVirtualBackgroundImage(await resizeImage(file, 1280, 720));
            setVirtualBackground('image');
        } catch (err) {
            log.error('Failed to resize image:', err);
        }
    };

    return (
        <RightPanel
            label="Camera effects"
            icon={<ImageIcon className="w-4 h-4 shrink-0 text-primary" />}
            title="Camera effects"
            closeLabel="Close camera effects"
            onClose={() => setOpen(false)}
        >
            <div className="space-y-6">
                <CameraPreview />

                <div className="grid grid-cols-3 gap-2 bg-surface-2 p-1.5 rounded-2xl border border-line-subtle">
                    {EFFECTS.map(effect => {
                        const active = virtualBackground === effect.id;
                        return (
                            <button
                                key={effect.id}
                                type="button"
                                onClick={() => setVirtualBackground(effect.id)}
                                aria-pressed={active}
                                className={`flex flex-col items-center justify-center gap-1.5 py-3 rounded-xl transition-all ${active ? 'bg-surface text-primary shadow-sm' : 'text-text-muted hover:text-text-main'}`}
                            >
                                <effect.icon className={`w-5 h-5 ${active ? '' : 'opacity-70'}`} />
                                <span className="text-xs font-bold">{effect.label}</span>
                            </button>
                        );
                    })}
                </div>

                {virtualBackground === 'blur' && (
                    <div className="space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
                        <p className="text-xs font-bold text-text-muted uppercase tracking-wider px-1">Blur Intensity</p>
                        <SettingsSlider
                            value={blurRadius}
                            onChange={setBlurRadius}
                            min={5}
                            max={30}
                            step={1}
                            label={`${Math.round(((blurRadius - 5) / 25) * 100)}%`}
                        />
                    </div>
                )}

                {virtualBackground === 'image' && (
                    <div className="space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
                        <input type="file" accept="image/*" ref={fileInputRef} onChange={handleImageUpload} className="hidden" />
                        <div className="grid grid-cols-2 gap-3">
                            <button
                                type="button"
                                onClick={() => fileInputRef.current?.click()}
                                className="flex flex-col items-center justify-center gap-2 p-4 rounded-2xl border-2 border-dashed border-line-subtle hover:border-primary hover:bg-primary/5 text-text-muted hover:text-primary transition-all aspect-video"
                            >
                                <Upload className="w-5 h-5" />
                                <span className="text-xs font-bold">Upload image</span>
                            </button>
                            {virtualBackgroundImage && (
                                <div className="relative group aspect-video rounded-2xl overflow-hidden border border-line-subtle">
                                    <img src={virtualBackgroundImage} alt="Custom background" className="absolute inset-0 w-full h-full object-cover" />
                                    <button
                                        type="button"
                                        onClick={() => setVirtualBackgroundImage(null)}
                                        aria-label="Remove background image"
                                        className="absolute top-2 right-2 p-1.5 bg-black/50 hover:bg-primary text-white rounded-xl backdrop-blur-md transition-all"
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </RightPanel>
    );
}
