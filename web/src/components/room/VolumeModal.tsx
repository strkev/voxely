import React, { useEffect, useRef, useState, useCallback } from 'react';
import { X, Volume2, VolumeX, RotateCcw } from '@/lib/icons';
import { Modal } from '@/components/ui/Modal';

/** Per-person volume in percent: 100 is normal, above that is amplified. */
export const VOLUME_DEFAULT = 100;
export const VOLUME_MAX = 200;

const clampVolume = (v: number) => Math.max(0, Math.min(VOLUME_MAX, Math.round(v)));

interface VolumeModalProps {
    isOpen: boolean;
    onClose: () => void;
    volume: number;
    onVolumeChange: (volume: number) => void;
    participantName: string;
    muted: boolean;
    onToggleMute: () => void;
    /** "Even out volume" is on: one level for everyone, only muting is per person. */
    levelled: boolean;
}

const LEVELLED_NOTE = 'Evened out automatically: this slider sets everyone.';

/** Phones (and narrow windows): a big vertical slider in a dialog. */
export function VolumeModal({
    isOpen,
    onClose,
    volume,
    onVolumeChange,
    participantName,
    muted,
    onToggleMute,
    levelled,
}: VolumeModalProps) {
    const sliderRef = useRef<HTMLDivElement>(null);
    const [isDragging, setIsDragging] = useState(false);
    const [localDragVolume, setLocalDragVolume] = useState<number | null>(null);
    const currentVolume = localDragVolume !== null ? localDragVolume : volume;

    const lastUpdateRef = useRef<number>(0);
    // The last dragged value, so releasing always applies it (updates are throttled).
    const localDragVolumeRef = useRef<number | null>(null);
    localDragVolumeRef.current = localDragVolume;

    const handleUpdateVolume = useCallback((clientY: number) => {
        if (!sliderRef.current) return;
        const rect = sliderRef.current.getBoundingClientRect();
        let v = (1 - (clientY - rect.top) / rect.height) * VOLUME_MAX;
        // Snap to 100 % so the normal level is easy to hit.
        if (Math.abs(v - VOLUME_DEFAULT) < 4) v = VOLUME_DEFAULT;
        v = clampVolume(v);
        setLocalDragVolume(v);

        const now = Date.now();
        if (now - lastUpdateRef.current > 32) {
            onVolumeChange(v);
            lastUpdateRef.current = now;
        }
    }, [onVolumeChange]);

    const handleMouseDown = (e: React.MouseEvent) => {
        setIsDragging(true);
        handleUpdateVolume(e.clientY);
    };

    const handleTouchStart = (e: React.TouchEvent) => {
        setIsDragging(true);
        handleUpdateVolume(e.touches[0].clientY);
    };

    useEffect(() => {
        if (!isDragging) return;

        const handleMouseMove = (e: MouseEvent) => handleUpdateVolume(e.clientY);
        const handleTouchMove = (e: TouchEvent) => handleUpdateVolume(e.touches[0].clientY);
        const handleEnd = () => {
            setIsDragging(false);
            if (localDragVolumeRef.current !== null) onVolumeChange(localDragVolumeRef.current);
            setLocalDragVolume(null);
        };

        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleEnd);
        window.addEventListener('touchmove', handleTouchMove);
        window.addEventListener('touchend', handleEnd);

        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleEnd);
            window.removeEventListener('touchmove', handleTouchMove);
            window.removeEventListener('touchend', handleEnd);
        };
    }, [isDragging, handleUpdateVolume, onVolumeChange]);

    const onSliderKey = (e: React.KeyboardEvent) => {
        const step = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 5 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -5
            : e.key === 'PageUp' ? 20 : e.key === 'PageDown' ? -20 : e.key === 'Home' ? -VOLUME_MAX : e.key === 'End' ? VOLUME_MAX : 0;
        if (!step) return;
        e.preventDefault();
        onVolumeChange(clampVolume(volume + step));
    };

    if (!isOpen) return null;


    const fill = (currentVolume / VOLUME_MAX) * 100;
    const normalAt = (VOLUME_DEFAULT / VOLUME_MAX) * 100;

    return (
        <Modal
            onClose={onClose}
            label={`Volume of ${participantName}`}
            className="modal-panel--bare max-w-[280px] items-center gap-8 select-none"
        >
            {/* Header Info */}
            <div className="text-center space-y-2 pointer-events-none">
                <h2 className="text-4xl font-bold text-white tracking-tight tabular-nums">
                    {currentVolume} <span className="text-white/40 font-light">%</span>
                </h2>
                <p className="text-white/60 text-sm font-medium uppercase tracking-wider">
                    {levelled ? 'Everyone' : participantName}
                </p>
                {levelled && <p className="text-white/50 text-xs">{LEVELLED_NOTE}</p>}
            </div>

            <div
                ref={sliderRef}
                role="slider"
                tabIndex={0}
                aria-label={`Volume of ${participantName}`}
                aria-orientation="vertical"
                aria-valuemin={0}
                aria-valuemax={VOLUME_MAX}
                aria-valuenow={currentVolume}
                aria-valuetext={`${currentVolume} %`}
                onKeyDown={onSliderKey}
                onMouseDown={handleMouseDown}
                onTouchStart={handleTouchStart}
                className={`relative w-32 h-64 bg-white/10 rounded-3xl overflow-hidden touch-none shadow-2xl border border-white/5 active:scale-[0.98] transition-all duration-200 ${isDragging ? 'cursor-ns-resize' : 'cursor-pointer'}`}
            >
                {/* The Fill Background */}
                <div
                    className="absolute bottom-0 left-0 right-0 bg-primary"
                    style={{ height: `${fill}%` }}
                />

                {/* 100 % mark: above it the voice is amplified */}
                <div className="absolute right-0 h-0.5 w-3 rounded-l-full bg-white/50 pointer-events-none" style={{ bottom: `${normalAt}%` }}>
                    <span className="absolute right-4 -top-[7px] text-[10px] font-semibold text-white/70">100</span>
                </div>

                {/* Glass Effect Overlay */}
                <div className="absolute inset-0 bg-gradient-to-b from-white/10 to-transparent pointer-events-none" />

                {/* Icons inside slider */}
                <div className="absolute inset-0 flex flex-col items-center justify-between p-8 pointer-events-none">
                    <Volume2 className={`w-8 h-8 transition-colors duration-300 ${currentVolume > VOLUME_DEFAULT ? 'text-white' : 'text-white/40'}`} />
                    <VolumeX className={`w-8 h-8 transition-colors duration-300 ${currentVolume === 0 ? 'text-white' : 'text-white/40'}`} />
                </div>
            </div>

            <div className="flex items-center gap-3">
                {levelled && (
                    <button
                        onClick={onToggleMute}
                        aria-pressed={muted}
                        aria-label={muted ? `Unmute ${participantName} for me` : `Mute ${participantName} for me`}
                        title={muted ? `Unmute ${participantName} for me` : `Mute ${participantName} for me`}
                        className={`h-14 max-w-[11rem] pl-4 pr-5 rounded-full flex items-center gap-2 text-white text-sm font-semibold transition-all duration-200 active:scale-95 shadow-lg border border-white/10 ${muted ? 'bg-danger' : 'bg-white/10 hover:bg-white/20'}`}
                    >
                        {muted ? <VolumeX className="w-5 h-5 shrink-0" /> : <Volume2 className="w-5 h-5 shrink-0" />}
                        <span className="truncate">{muted ? 'Unmute' : 'Mute'} {participantName}</span>
                    </button>
                )}
                {currentVolume !== VOLUME_DEFAULT && (
                    <button
                        onClick={() => onVolumeChange(VOLUME_DEFAULT)}
                        aria-label="Reset to 100 %"
                        title="Reset to 100 %"
                        className="p-4 rounded-full bg-white/10 hover:bg-white/20 text-white transition-all duration-200 hover:scale-110 active:scale-95 shadow-lg border border-white/10"
                    >
                        <RotateCcw className="w-6 h-6" />
                    </button>
                )}
                {/* Close Button */}
                <button
                    onClick={onClose}
                    aria-label="Close"
                    className="p-4 rounded-full bg-white/10 hover:bg-white/20 text-white transition-all duration-200 hover:scale-110 active:scale-95 shadow-lg border border-white/10"
                >
                    <X className="w-6 h-6" />
                </button>
            </div>
        </Modal>
    );
}

/**
 * Desktop: a small panel inside the person's tile, at the volume button.
 * Closes on Escape or a click outside.
 */
export function VolumePopover({
    onClose,
    volume,
    muted,
    onVolumeChange,
    onToggleMute,
    participantName,
    levelled,
}: {
    levelled: boolean;
    onClose: () => void;
    volume: number;
    muted: boolean;
    onVolumeChange: (volume: number) => void;
    onToggleMute: () => void;
    participantName: string;
}) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const onDown = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) onClose();
        };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey, true);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey, true);
        };
    }, [onClose]);

    // Evened out, the slider is everyone's: only "Mute for me" silences this person.
    const silent = muted || (!levelled && volume === 0);
    const normalAt = (VOLUME_DEFAULT / VOLUME_MAX) * 100;

    return (
        <div
            ref={ref}
            role="dialog"
            aria-label={`Volume of ${participantName}`}
            onClick={e => e.stopPropagation()}
            className="absolute top-2 left-2 z-40 w-[min(16rem,calc(100%-1rem))] p-3 rounded-xl bg-raised border border-line shadow-xl animate-in"
        >
            <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-xs font-semibold text-text-main truncate">{participantName}</span>
                <span className={`text-xs font-semibold tabular-nums shrink-0 ${volume > VOLUME_DEFAULT ? 'text-primary' : 'text-text-muted'}`}>
                    {silent ? 'Muted' : levelled ? `Everyone ${volume} %` : `${volume} %`}
                </span>
            </div>
            <div className="flex items-center gap-2">
                <button
                    onClick={onToggleMute}
                    title={silent ? 'Unmute for me' : 'Mute for me'}
                    aria-label={silent ? `Unmute ${participantName} for me` : `Mute ${participantName} for me`}
                    className={`w-8 h-8 shrink-0 rounded-lg flex items-center justify-center transition-colors hover:bg-tint ${silent ? 'text-danger' : 'text-text-main'}`}
                >
                    {silent ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>
                <div className="relative flex-1 flex items-center">
                    <input
                        type="range"
                        min={0}
                        max={VOLUME_MAX}
                        step={5}
                        value={volume}
                        aria-label={levelled ? 'Volume of everyone' : `Volume of ${participantName}`}
                        aria-valuetext={`${volume} %`}
                        onInput={e => onVolumeChange(clampVolume(Number(e.currentTarget.value)))}
                        className="w-full accent-[var(--color-primary)] cursor-pointer"
                    />
                    {/* 100 % mark */}
                    <span
                        className="absolute top-full mt-0.5 -translate-x-1/2 text-[10px] text-text-faint pointer-events-none"
                        style={{ left: `${normalAt}%` }}
                    >
                        100
                    </span>
                </div>
                <button
                    onClick={() => onVolumeChange(VOLUME_DEFAULT)}
                    disabled={volume === VOLUME_DEFAULT && (levelled || !muted)}
                    title="Reset to 100 %"
                    aria-label="Reset to 100 %"
                    className="w-8 h-8 shrink-0 rounded-lg flex items-center justify-center text-text-muted transition-colors hover:bg-tint hover:text-text-main disabled:opacity-30 disabled:pointer-events-none"
                >
                    <RotateCcw className="w-3.5 h-3.5" />
                </button>
            </div>
            {levelled && <p className="mt-5 text-[11px] leading-snug text-text-muted">{LEVELLED_NOTE}</p>}
        </div>
    );
}
