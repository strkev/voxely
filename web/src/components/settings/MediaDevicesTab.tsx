import { PushToTalkSetting } from '@/components/settings/PushToTalk';
import React, { useState, useEffect, useRef } from 'react';
import { useSettingsStore, type NoiseSuppressionMode } from '@/store/useSettingsStore';
import { SettingsOptionButton } from '@/components/ui/SettingsOptionButton';
import { SettingsSlider } from '@/components/ui/SettingsSlider';
import { SettingsSelect } from '@/components/ui/SettingsSelect';
import { SettingsToggle } from '@/components/ui/SettingsToggle';
import { OUTPUT_SELECTION_SUPPORTED, SPATIAL_AUDIO_SUPPORTED, VOICE_LEVELLING_SUPPORTED } from '@/lib/audio-playback';
import { AudioLines, Headphones, Mic, Volume2, Video, ChevronDown, Loader2 } from '@/lib/icons';
import { logger } from '@/lib/log';

const log = logger('mic-test');

const NOISE_SUPPRESSION_OPTIONS: { value: NoiseSuppressionMode; label: string; desc: string }[] = [
    { value: 'off', label: 'Off', desc: 'No background noise reduction' },
    { value: 'rnnoise', label: 'RNNoise', desc: 'AI-powered (best quality, low latency)' },
    { value: 'native', label: 'Native', desc: 'Browser built-in (zero latency)' },
    { value: 'filter', label: 'Filter', desc: 'Bandpass filter (removes rumble & hiss)' },
];

/** Real devices only: the browser's 'default' / 'communications' aliases are left out. */
function realDevices(devices: MediaDeviceInfo[]) {
    return devices.filter(d => d.deviceId !== 'default' && d.deviceId !== 'communications');
}

function audioConstraints(deviceId: string | null): MediaStreamConstraints {
    return { audio: deviceId ? { deviceId: { ideal: deviceId } } : true };
}

// ─── Level meter ─────────────────────────────────────────────────────────────

function VolumeMeter({ level }: { level: number }) {
    return (
        <div className="h-1.5 w-full bg-surface-4 rounded-full overflow-hidden flex gap-0.5 p-0.5" aria-hidden>
            {[...Array(20)].map((_, i) => {
                const isActive = (i / 20) < level;
                let colorClass = 'bg-status-online';
                if (i > 14) colorClass = 'bg-status-away';
                if (i > 17) colorClass = 'bg-danger-strong';
                return (
                    <div
                        key={i}
                        className={`flex-1 rounded-sm transition-all duration-75 ${isActive ? colorClass : 'bg-surface-3'}`}
                        style={{ opacity: isActive ? 1 : 0.3 }}
                    />
                );
            })}
        </div>
    );
}

/**
 * Live input level of the chosen microphone (with the input gain applied),
 * while the Devices tab is open. Closes the microphone again on unmount.
 */
function useMicLevel(deviceId: string | null, gain: number) {
    const [level, setLevel] = useState(0);
    const [blocked, setBlocked] = useState(false);
    const gainNodeRef = useRef<GainNode | null>(null);

    useEffect(() => {
        if (gainNodeRef.current) gainNodeRef.current.gain.setTargetAtTime(gain, 0, 0.05);
    }, [gain]);

    useEffect(() => {
        let cancelled = false;
        let stream: MediaStream | null = null;
        let ctx: AudioContext | null = null;
        let frame: number | null = null;

        (async () => {
            try {
                stream = await navigator.mediaDevices.getUserMedia(audioConstraints(deviceId));
                setBlocked(false);
                if (cancelled) {
                    stream.getTracks().forEach(t => t.stop());
                    return;
                }
                const Ctx = window.AudioContext || window.webkitAudioContext;
                ctx = new Ctx();
                const source = ctx.createMediaStreamSource(stream);
                const gainNode = ctx.createGain();
                gainNode.gain.value = useSettingsStore.getState().microphoneGain;
                gainNodeRef.current = gainNode;
                const analyser = ctx.createAnalyser();
                analyser.fftSize = 256;
                source.connect(gainNode);
                gainNode.connect(analyser);

                const data = new Uint8Array(analyser.frequencyBinCount);
                const update = () => {
                    analyser.getByteFrequencyData(data);
                    let sum = 0;
                    for (let i = 0; i < data.length; i++) sum += data[i];
                    setLevel(Math.min(1, sum / data.length / 100));
                    frame = requestAnimationFrame(update);
                };
                update();
            } catch (err) {
                log.warn('Microphone level not available:', err);
                if (!cancelled) setBlocked(true);
            }
        })();

        return () => {
            cancelled = true;
            if (frame) cancelAnimationFrame(frame);
            stream?.getTracks().forEach(t => t.stop());
            void ctx?.close();
            gainNodeRef.current = null;
            setLevel(0);
        };
    }, [deviceId]);

    return { level, blocked };
}

// ─── Microphone test (record & play back) ────────────────────────────────────

function MicTest({ deviceId, gain, outputDeviceId }: { deviceId: string | null; gain: number; outputDeviceId: string | null }) {
    const [recording, setRecording] = useState(false);
    const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
    const [playing, setPlaying] = useState(false);

    const streamRef = useRef<MediaStream | null>(null);
    const ctxRef = useRef<AudioContext | null>(null);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const chunksRef = useRef<Blob[]>([]);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    const stopRecording = () => {
        setRecording(false);
        if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop();
        streamRef.current?.getTracks().forEach(t => t.stop());
        streamRef.current = null;
        void ctxRef.current?.close();
        ctxRef.current = null;
    };

    const stopPlayback = () => {
        if (audioRef.current) {
            audioRef.current.pause();
            audioRef.current.currentTime = 0;
        }
        setPlaying(false);
    };

    const startRecording = async () => {
        try {
            stopPlayback();
            setRecordedUrl(null);
            chunksRef.current = [];

            const stream = await navigator.mediaDevices.getUserMedia(audioConstraints(deviceId));
            streamRef.current = stream;
            const Ctx = window.AudioContext || window.webkitAudioContext;
            const ctx = new Ctx();
            ctxRef.current = ctx;
            const source = ctx.createMediaStreamSource(stream);
            const gainNode = ctx.createGain();
            gainNode.gain.value = gain;
            const destination = ctx.createMediaStreamDestination();
            source.connect(gainNode);
            gainNode.connect(destination);

            const mimeType = MediaRecorder.isTypeSupported('audio/webm')
                ? 'audio/webm'
                : MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : 'audio/aac';
            // Records the amplified stream, so the gain can be judged by ear.
            const recorder = new MediaRecorder(destination.stream, { mimeType });
            recorderRef.current = recorder;
            recorder.ondataavailable = e => { if (e.data.size > 0) chunksRef.current.push(e.data); };
            recorder.onstop = () => setRecordedUrl(URL.createObjectURL(new Blob(chunksRef.current, { type: mimeType })));
            recorder.start();
            setRecording(true);
        } catch (err) {
            log.error('Failed to start mic test:', err);
        }
    };

    const play = () => {
        if (!recordedUrl || !audioRef.current) return;
        if ('setSinkId' in HTMLMediaElement.prototype && outputDeviceId) {
            audioRef.current.setSinkId(outputDeviceId).catch((err: unknown) => log.warn('Failed to set sink ID:', err));
        }
        setPlaying(true);
        audioRef.current.currentTime = 0;
        audioRef.current.play().catch(err => {
            log.error('Playback failed:', err);
            setPlaying(false);
        });
    };

    useEffect(() => () => {
        stopRecording();
        if (recordedUrl) URL.revokeObjectURL(recordedUrl);
    }, [recordedUrl]);

    return (
        <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
                <p className="text-sm font-semibold text-text-main">Test Microphone</p>
                <p className="text-xs text-text-muted">
                    {recording ? 'Recording… say something.' : 'Record a short clip and listen to it.'}
                </p>
            </div>
            <div className="flex gap-2 shrink-0">
                {recordedUrl && !recording && (
                    <button
                        type="button"
                        onClick={playing ? stopPlayback : play}
                        className={`flex items-center gap-2 px-4 py-1.5 rounded-xl text-xs font-bold transition-all shadow-sm ${playing ? 'bg-surface-3 text-text-muted' : 'bg-success-soft text-success'}`}
                    >
                        {playing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Volume2 className="w-3 h-3" />}
                        {playing ? 'Stop' : 'Play'}
                    </button>
                )}
                <button
                    type="button"
                    onClick={recording ? stopRecording : startRecording}
                    className={`px-4 py-1.5 rounded-xl text-xs font-bold transition-all ${recording ? 'bg-danger-soft text-danger' : 'bg-primary text-white shadow-sm hover:bg-primary-hover'}`}
                >
                    {recording ? 'Stop' : 'Record'}
                </button>
            </div>
            <audio
                key={recordedUrl || 'empty'}
                ref={audioRef}
                src={recordedUrl || undefined}
                onEnded={() => setPlaying(false)}
                className="hidden"
            />
        </div>
    );
}

// ─── Section header ──────────────────────────────────────────────────────────

function SectionHeader({ icon: Icon, title, subtitle }: { icon: React.ElementType; title: string; subtitle: string }) {
    return (
        <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-primary/5 flex items-center justify-center shrink-0">
                <Icon className="w-5 h-5 text-primary" />
            </div>
            <div>
                <h4 className="text-sm font-bold text-text-main">{title}</h4>
                <p className="text-xs text-text-muted">{subtitle}</p>
            </div>
        </div>
    );
}

// ─── Devices tab ─────────────────────────────────────────────────────────────

interface DevicesTabProps {
    audioDevices: MediaDeviceInfo[];
    audioOutputDevices: MediaDeviceInfo[];
    videoDevices: MediaDeviceInfo[];
}

/** Microphone, speaker and camera. */
export function DevicesTab({ audioDevices, audioOutputDevices, videoDevices }: DevicesTabProps) {
    const {
        noiseSuppressionMode, microphoneGain,
        audioDeviceId, audioOutputDeviceId, videoDeviceId, spatialAudio, voiceLevelling,
        setNoiseSuppressionMode, setMicrophoneGain,
        setAudioDeviceId, setAudioOutputDeviceId, setVideoDeviceId, setSpatialAudio, setVoiceLevelling,
    } = useSettingsStore();
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [speakerAdvancedOpen, setSpeakerAdvancedOpen] = useState(false);
    const { level, blocked: micBlocked } = useMicLevel(audioDeviceId, microphoneGain);

    const mics = realDevices(audioDevices);
    const speakers = realDevices(audioOutputDevices);
    const cameras = realDevices(videoDevices);
    // The selection is only worth showing when there is an actual choice to make.
    const showSpeaker = OUTPUT_SELECTION_SUPPORTED && speakers.length > 1;

    return (
        <div className="animate-in fade-in slide-in-from-bottom-2 duration-300 space-y-10">
            {/* Microphone */}
            <div className="space-y-6">
                <SectionHeader icon={Mic} title="Microphone" subtitle="Input device and voice processing" />
                <div className="space-y-6 pl-1">
                    <div className="space-y-3">
                        <SettingsSelect
                            value={audioDeviceId}
                            onChange={(val) => setAudioDeviceId(val || null, mics.find(d => d.deviceId === val)?.label ?? null)}
                            placeholder="System Default"
                            options={mics.map(d => ({ value: d.deviceId, label: d.label || `Microphone ${d.deviceId.slice(0, 5)}…` }))}
                        />
                        {/* Live input level: speak to see it move. */}
                        <div className="flex items-center gap-3 px-1">
                            <span className="shrink-0 text-xs font-medium text-text-muted w-20">Input level</span>
                            {micBlocked ? (
                                <span className="text-xs text-text-muted">No microphone access – allow it in the browser.</span>
                            ) : (
                                <VolumeMeter level={level} />
                            )}
                        </div>
                    </div>

                    <PushToTalkSetting />

                    <div className="space-y-4">
                        <p className="text-xs font-bold text-text-muted uppercase tracking-wider">Noise Suppression</p>
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
                            {NOISE_SUPPRESSION_OPTIONS.map(opt => (
                                <SettingsOptionButton
                                    key={opt.value}
                                    active={noiseSuppressionMode === opt.value}
                                    onClick={() => setNoiseSuppressionMode(opt.value)}
                                >
                                    {opt.label}
                                </SettingsOptionButton>
                            ))}
                        </div>
                        <p className="text-xs text-text-muted italic">
                            {NOISE_SUPPRESSION_OPTIONS.find(o => o.value === noiseSuppressionMode)?.desc}
                        </p>
                    </div>

                    <div className="rounded-2xl border border-line-subtle bg-surface-2">
                        <button
                            type="button"
                            onClick={() => setAdvancedOpen(o => !o)}
                            aria-expanded={advancedOpen}
                            className="w-full flex items-center justify-between px-4 py-3 text-sm font-semibold text-text-main"
                        >
                            Advanced
                            <ChevronDown className={`w-4 h-4 text-text-muted transition-transform duration-200 ${advancedOpen ? 'rotate-180' : ''}`} />
                        </button>
                        {advancedOpen && (
                            <div className="px-4 pb-4 space-y-6 animate-in fade-in slide-in-from-top-2 duration-200">
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between">
                                        <p className="text-xs font-bold text-text-muted uppercase tracking-wider">Input Gain</p>
                                        <span className="text-xs font-mono font-bold text-primary px-2 py-0.5">{microphoneGain.toFixed(1)}x</span>
                                    </div>
                                    <SettingsSlider
                                        value={microphoneGain * 10}
                                        onChange={(v) => setMicrophoneGain(v / 10)}
                                        min={0}
                                        max={50}
                                        step={1}
                                        leftIcon={Mic}
                                    />
                                </div>
                                <div className="h-px bg-line-subtle" />
                                <MicTest deviceId={audioDeviceId} gain={microphoneGain} outputDeviceId={audioOutputDeviceId} />
                            </div>
                        )}
                    </div>
                </div>
            </div>

            <div className="h-px bg-surface-3" />

            {/* Speaker */}
            <div className="space-y-6">
                <SectionHeader icon={Volume2} title="Speaker" subtitle="Speakers or headphones for incoming audio" />
                <div className="pl-1 space-y-3">
                    {showSpeaker && (
                        <SettingsSelect
                            value={audioOutputDeviceId}
                            onChange={(val) => setAudioOutputDeviceId(val || null, speakers.find(d => d.deviceId === val)?.label ?? null)}
                            placeholder="System Default"
                            options={speakers.map(d => ({ value: d.deviceId, label: d.label || `Speaker ${d.deviceId.slice(0, 5)}…` }))}
                        />
                    )}
                    <div className="rounded-2xl border border-line-subtle bg-surface-2">
                        <button
                            type="button"
                            onClick={() => setSpeakerAdvancedOpen(o => !o)}
                            aria-expanded={speakerAdvancedOpen}
                            className="w-full flex items-center justify-between px-4 py-3 text-sm font-semibold text-text-main"
                        >
                            Advanced
                            <ChevronDown className={`w-4 h-4 text-text-muted transition-transform duration-200 ${speakerAdvancedOpen ? 'rotate-180' : ''}`} />
                        </button>
                        {speakerAdvancedOpen && (
                            <div className="px-4 pb-4 space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
                                <SettingsToggle
                                    label="Spatial audio"
                                    description={SPATIAL_AUDIO_SUPPORTED
                                        ? 'Voices come from where people are on your screen. Best with headphones.'
                                        : 'Not available in this browser.'}
                                    value={spatialAudio && SPATIAL_AUDIO_SUPPORTED}
                                    onChange={() => setSpatialAudio(!spatialAudio)}
                                    icon={Headphones}
                                    disabled={!SPATIAL_AUDIO_SUPPORTED}
                                />
                                <SettingsToggle
                                    label="Even out volume"
                                    description={VOICE_LEVELLING_SUPPORTED
                                        ? 'Quiet people get louder, loud people quieter. The volume slider then sets everyone at once.'
                                        : 'Not available in this browser.'}
                                    value={voiceLevelling && VOICE_LEVELLING_SUPPORTED}
                                    onChange={() => setVoiceLevelling(!voiceLevelling)}
                                    icon={AudioLines}
                                    disabled={!VOICE_LEVELLING_SUPPORTED}
                                />
                            </div>
                        )}
                    </div>
                </div>
            </div>

            <div className="h-px bg-surface-3" />

            {/* Camera */}
            <div className="space-y-6">
                <SectionHeader icon={Video} title="Camera" subtitle="Quality and effects can be changed in the call" />
                <div className="pl-1">
                    <SettingsSelect
                        value={videoDeviceId}
                        onChange={(val) => setVideoDeviceId(val || null, cameras.find(d => d.deviceId === val)?.label ?? null)}
                        placeholder="System Default"
                        options={cameras.map(d => ({ value: d.deviceId, label: d.label || `Camera ${d.deviceId.slice(0, 5)}…` }))}
                    />
                </div>
            </div>
        </div>
    );
}
