import React, { useState, useRef, useEffect } from 'react';
import { useTrackToggle, useMediaDeviceSelect } from '@/lib/livekit-react';
import { Track } from 'livekit-client';
import { Mic, MicOff, Video, VideoOff, MonitorUp, MonitorOff, ChevronDown, Check } from '@/lib/icons';
import {
    useSettingsStore, SCREEN_FPS_OPTIONS, SCREEN_RES_OPTIONS, screenShareCaptureResolution,
    type ScreenShareFps, type ScreenShareResolution,
} from '@/store/useSettingsStore';

function DeviceMenu({ 
    kind, 
    onClose,
    isDark
}: { 
    kind: 'audioinput' | 'videoinput';
    onClose: () => void;
    isDark: boolean;
}) {
    const { devices, activeDeviceId, setActiveMediaDevice } = useMediaDeviceSelect({ kind });
    const setAudioDeviceId = useSettingsStore(state => state.setAudioDeviceId);
    const setVideoDeviceId = useSettingsStore(state => state.setVideoDeviceId);

    return (
        <div 
            className={`
                z-[100] border rounded-2xl shadow-xl overflow-hidden animate-in fade-in slide-in-from-bottom-2
                fixed bottom-[90px] left-1/2 -translate-x-1/2 w-[calc(100vw-2rem)] max-w-xs
                sm:absolute sm:bottom-full sm:left-auto sm:right-0 sm:translate-x-0 sm:mb-2 sm:w-60 sm:max-w-none
                ${isDark ? 'bg-[#222222] border-white/10' : 'bg-white border-gray-200'}
            `}
        >
            <div className="py-1 max-h-60 overflow-y-auto scrollbar-hide">
                {devices.length === 0 ? (
                    <div className={`px-5 py-4 text-sm ${isDark ? 'text-gray-400' : 'text-gray-500'}`}>Keine Geräte gefunden</div>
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
                                className={`w-full text-left px-5 py-3 text-sm flex items-center justify-between transition-colors ${isDark ? 'hover:bg-white/5 text-gray-200' : 'hover:bg-gray-50 text-gray-900'}`}
                            >
                                <span className="truncate pr-3">{device.label || 'Unbekanntes Gerät'}</span>
                                {activeDeviceId === device.deviceId && (
                                    <Check className="w-5 h-5 text-primary shrink-0" />
                                )}
                            </button>
                        ))}
                    </>
                )}
            </div>
        </div>
    );
}


const MENU_CLASS = `
    z-[100] border rounded-2xl shadow-xl overflow-hidden animate-in fade-in slide-in-from-bottom-2
    fixed bottom-[90px] left-1/2 -translate-x-1/2 w-[calc(100vw-2rem)] max-w-xs
    sm:absolute sm:bottom-full sm:left-auto sm:right-0 sm:translate-x-0 sm:mb-2 sm:w-60 sm:max-w-none
`;

/** Frame rate and resolution for screen sharing; applies live to a running share. */
function ScreenShareMenu({ isDark }: { isDark: boolean }) {
    const screenShareFps = useSettingsStore(s => s.screenShareFps);
    const screenShareResolution = useSettingsStore(s => s.screenShareResolution);
    const setScreenShareFps = useSettingsStore(s => s.setScreenShareFps);
    const setScreenShareResolution = useSettingsStore(s => s.setScreenShareResolution);
    const screenShareAudio = useSettingsStore(s => s.screenShareAudio);
    const setScreenShareAudio = useSettingsStore(s => s.setScreenShareAudio);

    const heading = `px-5 pt-3 pb-1 text-[11px] font-bold uppercase tracking-widest ${isDark ? 'text-gray-500' : 'text-gray-400'}`;
    const item = `w-full text-left px-5 py-2.5 text-sm flex items-center justify-between transition-colors ${isDark ? 'hover:bg-white/5 text-gray-200' : 'hover:bg-gray-50 text-gray-900'}`;

    return (
        <div className={`${MENU_CLASS} ${isDark ? 'bg-[#222222] border-white/10' : 'bg-white border-gray-200'}`}>
            <div className="py-1 max-h-[70vh] overflow-y-auto scrollbar-hide">
                <button onClick={() => setScreenShareAudio(!screenShareAudio)} className={item}>
                    <span>Share sound</span>
                    <span className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${screenShareAudio ? 'bg-primary' : isDark ? 'bg-white/20' : 'bg-gray-300'}`}>
                        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${screenShareAudio ? 'left-[18px]' : 'left-0.5'}`} />
                    </span>
                </button>
                <p className={`px-5 pb-2 text-xs ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>
                    Also tick “Share audio” in the browser's picker (Chrome/Edge).
                </p>
                <div className={`my-1 h-px ${isDark ? 'bg-white/10' : 'bg-gray-100'}`} />
                <div className={heading}>Frame rate</div>
                {SCREEN_FPS_OPTIONS.map((f: ScreenShareFps) => (
                    <button key={f} onClick={() => setScreenShareFps(f)} className={item}>
                        <span>{f} fps</span>
                        {screenShareFps === f && <Check className="w-5 h-5 text-primary shrink-0" />}
                    </button>
                ))}
                <div className={`my-1 h-px ${isDark ? 'bg-white/10' : 'bg-gray-100'}`} />
                <div className={heading}>Resolution</div>
                {SCREEN_RES_OPTIONS.map((r: ScreenShareResolution) => (
                    <button key={r} onClick={() => setScreenShareResolution(r)} className={item}>
                        <span>{r === 'Source' ? 'Source (native)' : r}</span>
                        {screenShareResolution === r && <Check className="w-5 h-5 text-primary shrink-0" />}
                    </button>
                ))}
            </div>
        </div>
    );
}

/** Capture and publish options for a new screen share, from the current settings. */
function screenShareOptions() {
    const { screenShareFps, screenShareResolution } = useSettingsStore.getState();
    return {
        capture: { audio: true, resolution: screenShareCaptureResolution(screenShareResolution, screenShareFps) },
        publish: { screenShareEncoding: { maxBitrate: 50_000_000, maxFramerate: screenShareFps } },
    };
}

// --- Hauptkomponente ---
export function CustomControlBar({ isDark }: { isDark: boolean }) {
    const [openMenu, setOpenMenu] = useState<'mic' | 'cam' | 'screen' | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);

    const { toggle: toggleMic, enabled: isMicEnabled } = useTrackToggle({ source: Track.Source.Microphone });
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
            className={`flex items-center gap-3 p-2 rounded-full backdrop-blur-md shadow-lg transition-colors duration-300 ${isDark ? 'bg-[#1A1A1A]/90' : 'bg-[#F2F2F2]/90'}`}
        >
            
            {/* --- Mikrofon Gruppe --- */}
            <div className={`relative flex items-stretch border rounded-full transition-colors shadow-sm ${isDark ? 'bg-[#2C2C2C] border-white/5' : 'bg-white border-gray-200'}`}>
                <button
                    onClick={() => toggleMic()}
                    className={`flex items-center gap-2.5 px-4 sm:px-5 py-2.5 text-sm font-medium rounded-l-full transition-colors ${isDark ? 'text-gray-200 hover:bg-white/5' : 'text-gray-900 hover:bg-gray-50'}`}
                >
                    {isMicEnabled ? <Mic className="w-5 h-5 shrink-0" /> : <MicOff className="w-5 h-5 shrink-0 text-red-500" />}
                    <span className="hidden sm:inline">Microphone</span>
                </button>
                <div className={`w-[1px] my-1.5 ${isDark ? 'bg-white/10' : 'bg-gray-200'}`} /> {/* Trennlinie */}
                <button
                    onClick={() => setOpenMenu(openMenu === 'mic' ? null : 'mic')}
                    className={`px-2.5 sm:px-3 rounded-r-full transition-colors flex items-center justify-center ${isDark ? 'hover:bg-white/5 text-gray-400' : 'hover:bg-gray-50 text-gray-600'}`}
                >
                    <ChevronDown className={`w-4 h-4 transition-transform duration-200 shrink-0 ${openMenu === 'mic' ? 'rotate-180' : ''}`} />
                </button>
                
                {openMenu === 'mic' && (
                    <DeviceMenu kind="audioinput" onClose={() => setOpenMenu(null)} isDark={isDark} />
                )}
            </div>

            {/* --- Kamera Gruppe --- */}
            <div className={`relative flex items-stretch border rounded-full transition-colors shadow-sm ${isDark ? 'bg-[#2C2C2C] border-white/5' : 'bg-white border-gray-200'}`}>
                <button
                    onClick={() => toggleCam()}
                    className={`flex items-center gap-2.5 px-4 sm:px-5 py-2.5 text-sm font-medium rounded-l-full transition-colors ${isDark ? 'text-gray-200 hover:bg-white/5' : 'text-gray-900 hover:bg-gray-50'}`}
                >
                    {isCamEnabled ? <Video className="w-5 h-5 shrink-0" /> : <VideoOff className="w-5 h-5 shrink-0 text-red-500" />}
                    <span className="hidden sm:inline">Camera</span>
                </button>
                <div className={`w-[1px] my-1.5 ${isDark ? 'bg-white/10' : 'bg-gray-200'}`} /> {/* Trennlinie */}
                <button
                    onClick={() => setOpenMenu(openMenu === 'cam' ? null : 'cam')}
                    className={`px-2.5 sm:px-3 rounded-r-full transition-colors flex items-center justify-center ${isDark ? 'hover:bg-white/5 text-gray-400' : 'hover:bg-gray-50 text-gray-600'}`}
                >
                    <ChevronDown className={`w-4 h-4 transition-transform duration-200 shrink-0 ${openMenu === 'cam' ? 'rotate-180' : ''}`} />
                </button>

                {openMenu === 'cam' && (
                    <DeviceMenu kind="videoinput" onClose={() => setOpenMenu(null)} isDark={isDark} />
                )}
            </div>

            {/* --- Screen Share Gruppe --- */}
            <div className={`relative hidden sm:flex items-stretch rounded-full transition-colors shadow-sm border ${
                isScreenShareEnabled
                    ? 'bg-primary border-primary text-white'
                    : isDark ? 'bg-[#2C2C2C] border-white/5' : 'bg-white border-gray-200'
            }`}>
                <button
                    onClick={() => toggleScreen()}
                    className={`flex items-center gap-2.5 px-4 sm:px-5 py-2.5 text-sm font-medium rounded-l-full transition-colors whitespace-nowrap ${
                        isScreenShareEnabled
                            ? 'hover:bg-[#E0484D]'
                            : isDark ? 'text-gray-200 hover:bg-white/5' : 'text-gray-900 hover:bg-gray-50'
                    }`}
                >
                    {isScreenShareEnabled ? <MonitorOff className="w-5 h-5 shrink-0" /> : <MonitorUp className="w-5 h-5 shrink-0" />}
                    <span className="hidden sm:inline">Share screen</span>
                </button>
                <div className={`w-[1px] my-1.5 ${isScreenShareEnabled ? 'bg-white/30' : isDark ? 'bg-white/10' : 'bg-gray-200'}`} />
                <button
                    onClick={() => setOpenMenu(openMenu === 'screen' ? null : 'screen')}
                    title="Screen share quality"
                    className={`px-2.5 sm:px-3 rounded-r-full transition-colors flex items-center justify-center ${
                        isScreenShareEnabled
                            ? 'hover:bg-[#E0484D]'
                            : isDark ? 'hover:bg-white/5 text-gray-400' : 'hover:bg-gray-50 text-gray-600'
                    }`}
                >
                    <ChevronDown className={`w-4 h-4 transition-transform duration-200 shrink-0 ${openMenu === 'screen' ? 'rotate-180' : ''}`} />
                </button>

                {openMenu === 'screen' && <ScreenShareMenu isDark={isDark} />}
            </div>

        </div>
    );
}
