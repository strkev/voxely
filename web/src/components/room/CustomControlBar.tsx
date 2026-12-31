import React, { useState, useRef, useEffect } from 'react';
import { useTrackToggle, useMediaDeviceSelect } from '@/lib/livekit-react';
import { Track } from 'livekit-client';
import { ReactionButton } from './Reactions';
import { Mic, MicOff, Video, VideoOff, MonitorUp, MonitorOff, ChevronDown, ChevronRight, Check, ImageIcon } from '@/lib/icons';
import { PushToTalkSetting } from '@/components/settings/PushToTalk';
import { useTalking } from '@/hooks/usePushToTalk';
import { hasKeyboard, talkKeyName } from '@/lib/push-to-talk';
import { useUIStore } from '@/store/useUIStore';
import {
    useSettingsStore, SCREEN_FPS_OPTIONS, SCREEN_RES_OPTIONS, QUALITY_OPTIONS,
    type ScreenShareFps, type ScreenShareMode, type ScreenShareResolution, type VideoQuality,
} from '@/store/useSettingsStore';
import { screenShareOptions } from '@/lib/screen-share';

function DeviceMenu({
    kind,
    onClose,
}: {
    kind: 'audioinput' | 'videoinput';
    onClose: () => void;
}) {
    const { devices, activeDeviceId, setActiveMediaDevice } = useMediaDeviceSelect({ kind });
    const setAudioDeviceId = useSettingsStore(state => state.setAudioDeviceId);
    const setVideoDeviceId = useSettingsStore(state => state.setVideoDeviceId);
    const videoQuality = useSettingsStore(state => state.videoQuality);
    const setVideoQuality = useSettingsStore(state => state.setVideoQuality);
    const setEffectsOpen = useUIStore(state => state.setEffectsOpen);
    const isCamera = kind === 'videoinput';
    const heading = `px-5 pt-3 pb-1 text-xs font-bold uppercase tracking-widest text-text-faint`;
    const item = `w-full text-left px-5 py-2.5 text-sm flex items-center justify-between transition-colors hover:bg-tint text-text-main`;

    return (
        <div 
            className={`
                z-(--z-dropdown) border rounded-2xl shadow-xl overflow-hidden animate-in fade-in slide-in-from-bottom-2
                fixed bottom-[90px] left-1/2 -translate-x-1/2 w-[calc(100vw-2rem)] max-w-xs
                sm:absolute sm:bottom-full sm:left-auto sm:right-0 sm:translate-x-0 sm:mb-2 sm:w-60 sm:max-w-none
                bg-raised border-line
            `}
        >
            <div className={`py-1 overflow-y-auto scrollbar-hide ${isCamera ? 'max-h-[70vh]' : 'max-h-80'}`}>
                {isCamera && <div className={heading}>Camera</div>}
                {devices.length === 0 ? (
                    <div className={`px-5 py-4 text-sm text-text-muted`}>No devices found</div>
                ) : (
                    <>
                        {devices.filter(d => d.deviceId !== 'default').map((device) => (
                            <button
                                key={device.deviceId}
                                onClick={() => {
                                    setActiveMediaDevice(device.deviceId);
                                    if (kind === 'audioinput') {
                                        setAudioDeviceId(device.deviceId, device.label);
                                    } else if (kind === 'videoinput') {
                                        setVideoDeviceId(device.deviceId, device.label);
                                    }
                                    onClose();
                                }}
                                className={`w-full text-left px-5 py-3 text-sm flex items-center justify-between transition-colors hover:bg-tint text-text-main`}
                            >
                                <span className="truncate pr-3">{device.label || 'Unknown device'}</span>
                                {activeDeviceId === device.deviceId && (
                                    <Check className="w-5 h-5 text-primary shrink-0" />
                                )}
                            </button>
                        ))}
                    </>
                )}
                {!isCamera && hasKeyboard() && (
                    <>
                        <div className="my-1 h-px bg-line" />
                        <PushToTalkSetting compact />
                    </>
                )}
                {isCamera && (
                    <>
                        <div className="my-1 h-px bg-line" />
                        <div className={heading}>Quality</div>
                        {QUALITY_OPTIONS.map((q: VideoQuality) => (
                            <button key={q} onClick={() => setVideoQuality(q)} className={item}>
                                <span>{q}</span>
                                {videoQuality === q && <Check className="w-5 h-5 text-primary shrink-0" />}
                            </button>
                        ))}
                        <div className="my-1 h-px bg-line" />
                        <button
                            onClick={() => { setEffectsOpen(true); onClose(); }}
                            className={item}
                        >
                            <span className="flex items-center gap-2"><ImageIcon className="w-4 h-4 text-text-muted" />Background effects</span>
                            <ChevronRight className="w-4 h-4 text-text-muted shrink-0" />
                        </button>
                    </>
                )}
            </div>
        </div>
    );
}


const MENU_CLASS = `
    z-(--z-dropdown) border rounded-2xl shadow-xl overflow-hidden animate-in fade-in slide-in-from-bottom-2
    fixed bottom-[90px] left-1/2 -translate-x-1/2 w-[calc(100vw-2rem)] max-w-xs
    sm:absolute sm:bottom-full sm:left-auto sm:right-0 sm:translate-x-0 sm:mb-2 sm:w-60 sm:max-w-none
`;

const SCREEN_MODES: { id: ScreenShareMode; label: string; hint: string }[] = [
    { id: 'detail', label: 'Text and details', hint: 'Sharpest picture' },
    { id: 'games', label: 'Games and video', hint: 'Smooth, 1080p at 60 fps' },
];

/** What a shared screen is optimised for, frame rate and resolution; applies live to a running share. */
function ScreenShareMenu() {
    const screenShareMode = useSettingsStore(s => s.screenShareMode);
    const setScreenShareMode = useSettingsStore(s => s.setScreenShareMode);
    const screenShareFps = useSettingsStore(s => s.screenShareFps);
    const screenShareResolution = useSettingsStore(s => s.screenShareResolution);
    const setScreenShareFps = useSettingsStore(s => s.setScreenShareFps);
    const setScreenShareResolution = useSettingsStore(s => s.setScreenShareResolution);
    const screenShareAudio = useSettingsStore(s => s.screenShareAudio);
    const setScreenShareAudio = useSettingsStore(s => s.setScreenShareAudio);

    const heading = `px-5 pt-3 pb-1 text-xs font-bold uppercase tracking-widest text-text-faint`;
    const item = `w-full text-left px-5 py-2.5 text-sm flex items-center justify-between transition-colors hover:bg-tint text-text-main`;

    return (
        <div className={`${MENU_CLASS} bg-raised border-line`}>
            <div className="py-1 max-h-[70vh] overflow-y-auto scrollbar-hide">
                <button onClick={() => setScreenShareAudio(!screenShareAudio)} className={item}>
                    <span>Share sound</span>
                    <span className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${screenShareAudio ? 'bg-primary' : 'bg-surface-4'}`}>
                        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${screenShareAudio ? 'left-[18px]' : 'left-0.5'}`} />
                    </span>
                </button>
                <p className={`px-5 pb-2 text-xs text-text-faint`}>
                    Also tick “Share audio” in the browser's picker (Chrome/Edge).
                </p>
                <div className={`my-1 h-px bg-line`} />
                <div className={heading}>Optimise for</div>
                {SCREEN_MODES.map(m => (
                    <button key={m.id} onClick={() => setScreenShareMode(m.id)} aria-pressed={screenShareMode === m.id} className={item}>
                        <span>
                            {m.label}
                            <span className="block text-xs text-text-faint">{m.hint}</span>
                        </span>
                        {screenShareMode === m.id && <Check className="w-5 h-5 text-primary shrink-0" />}
                    </button>
                ))}
                {screenShareMode === 'detail' && (
                    <>
                        <div className={`my-1 h-px bg-line`} />
                        <div className={heading}>Frame rate</div>
                        {SCREEN_FPS_OPTIONS.map((f: ScreenShareFps) => (
                            <button key={f} onClick={() => setScreenShareFps(f)} className={item}>
                                <span>{f} fps</span>
                                {screenShareFps === f && <Check className="w-5 h-5 text-primary shrink-0" />}
                            </button>
                        ))}
                        <div className={`my-1 h-px bg-line`} />
                        <div className={heading}>Resolution</div>
                        {SCREEN_RES_OPTIONS.map((r: ScreenShareResolution) => (
                            <button key={r} onClick={() => setScreenShareResolution(r)} className={item}>
                                <span>{r === 'Source' ? 'Source (native)' : r}</span>
                                {screenShareResolution === r && <Check className="w-5 h-5 text-primary shrink-0" />}
                            </button>
                        ))}
                    </>
                )}
            </div>
        </div>
    );
}

// --- Hauptkomponente ---
/** showLabels: text next to the icons; off when the room is too narrow for it. */
export function CustomControlBar({ showLabels = true }: { showLabels?: boolean }) {
    const [openMenu, setOpenMenu] = useState<'mic' | 'cam' | 'screen' | 'reactions' | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);

    const { toggle: toggleMic, enabled: isMicEnabled } = useTrackToggle({ source: Track.Source.Microphone });
    const talking = useTalking(t => t.talking);
    const pushToTalk = useSettingsStore(t => t.pushToTalk) && hasKeyboard();
    const talkKey = useSettingsStore(t => t.pushToTalkKey);
    const { toggle: toggleCam, enabled: isCamEnabled } = useTrackToggle({ source: Track.Source.Camera });
    const { toggle: toggleScreen, enabled: isScreenShareEnabled } = useTrackToggle({ source: Track.Source.ScreenShare, screenShareOptions });

    useEffect(() => {
        function handleClickOutside(event: MouseEvent) {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                setOpenMenu(null);
            }
        }
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    return (
        <div 
            ref={containerRef}
            // Äußerer Container
            className={`flex items-center gap-3 p-2 rounded-full backdrop-blur-md shadow-lg transition-colors duration-300 bg-glass`}
        >
            
            {/* --- Mikrofon Gruppe --- */}
            <div className={`relative flex items-stretch border rounded-full transition-colors shadow-sm bg-surface border-line`}>
                <button
                    onClick={() => toggleMic()}
                    title={!pushToTalk ? undefined : talking ? 'You are talking' : isMicEnabled ? 'Your microphone is on. Mute it to use push-to-talk.' : `Hold ${talkKeyName(talkKey)} to talk`}
                    data-talking={talking || undefined}
                    className={`flex items-center gap-2.5 p-3 text-sm font-medium rounded-l-full transition-colors hover:bg-tint ${talking ? 'text-success' : 'text-text-main'}`}
                >
                    {isMicEnabled ? <Mic className="w-5 h-5 shrink-0" /> : <MicOff className="w-5 h-5 shrink-0 text-danger" />}
                    {showLabels && <span>Microphone</span>}
                </button>
                <div className={`w-[1px] my-1.5 bg-line`} /> {/* Trennlinie */}
                <button
                    onClick={() => setOpenMenu(openMenu === 'mic' ? null : 'mic')}
                    aria-label="Microphone options"
                    aria-expanded={openMenu === 'mic'}
                    className={`px-3 rounded-r-full transition-colors flex items-center justify-center hover:bg-tint text-text-muted`}
                >
                    <ChevronDown className={`w-4 h-4 transition-transform duration-200 shrink-0 ${openMenu === 'mic' ? 'rotate-180' : ''}`} />
                </button>
                
                {openMenu === 'mic' && (
                    <DeviceMenu kind="audioinput" onClose={() => setOpenMenu(null)} />
                )}
            </div>

            {/* --- Kamera Gruppe --- */}
            <div className={`relative flex items-stretch border rounded-full transition-colors shadow-sm bg-surface border-line`}>
                <button
                    onClick={() => toggleCam()}
                    className={`flex items-center gap-2.5 p-3 text-sm font-medium rounded-l-full transition-colors text-text-main hover:bg-tint`}
                >
                    {isCamEnabled ? <Video className="w-5 h-5 shrink-0" /> : <VideoOff className="w-5 h-5 shrink-0 text-danger" />}
                    {showLabels && <span>Camera</span>}
                </button>
                <div className={`w-[1px] my-1.5 bg-line`} /> {/* Trennlinie */}
                <button
                    onClick={() => setOpenMenu(openMenu === 'cam' ? null : 'cam')}
                    aria-label="Camera options"
                    aria-expanded={openMenu === 'cam'}
                    className={`px-3 rounded-r-full transition-colors flex items-center justify-center hover:bg-tint text-text-muted`}
                >
                    <ChevronDown className={`w-4 h-4 transition-transform duration-200 shrink-0 ${openMenu === 'cam' ? 'rotate-180' : ''}`} />
                </button>

                {openMenu === 'cam' && (
                    <DeviceMenu kind="videoinput" onClose={() => setOpenMenu(null)} />
                )}
            </div>

            {/* --- Screen Share Gruppe --- */}
            <div className={`relative hidden sm:flex items-stretch rounded-full transition-colors shadow-sm border ${
                isScreenShareEnabled
                    ? 'bg-primary border-primary text-white'
                    : 'bg-surface border-line'
            }`}>
                <button
                    onClick={() => toggleScreen()}
                    className={`flex items-center gap-2.5 p-3 text-sm font-medium rounded-l-full transition-colors whitespace-nowrap ${
                        isScreenShareEnabled
                            ? 'hover:bg-primary-hover'
                            : 'text-text-main hover:bg-tint'
                    }`}
                >
                    {isScreenShareEnabled ? <MonitorOff className="w-5 h-5 shrink-0" /> : <MonitorUp className="w-5 h-5 shrink-0" />}
                    {showLabels && <span>Share screen</span>}
                </button>
                <div className={`w-[1px] my-1.5 ${isScreenShareEnabled ? 'bg-white/30' : 'bg-line'}`} />
                <button
                    onClick={() => setOpenMenu(openMenu === 'screen' ? null : 'screen')}
                    title="Screen share quality"
                    className={`px-3 rounded-r-full transition-colors flex items-center justify-center ${
                        isScreenShareEnabled
                            ? 'hover:bg-primary-hover'
                            : 'hover:bg-tint text-text-muted'
                    }`}
                >
                    <ChevronDown className={`w-4 h-4 transition-transform duration-200 shrink-0 ${openMenu === 'screen' ? 'rotate-180' : ''}`} />
                </button>

                {openMenu === 'screen' && <ScreenShareMenu />}
            </div>

            {/* --- Reactions --- */}
            <ReactionButton
                open={openMenu === 'reactions'}
                onToggle={() => setOpenMenu(openMenu === 'reactions' ? null : 'reactions')}
            />

        </div>
    );
}
