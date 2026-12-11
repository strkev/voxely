import React, { useEffect, useRef, useState, useCallback } from 'react';
import { X, Volume2, VolumeX } from '@/lib/icons';
import { Modal } from '@/components/ui/Modal';

interface VolumeModalProps {
    isOpen: boolean;
    onClose: () => void;
    volume: number;
    onVolumeChange: (volume: number) => void;
    participantName: string;
}

export function VolumeModal({
    isOpen,
    onClose,
    volume,
    onVolumeChange,
    participantName,
}: VolumeModalProps) {
    const sliderRef = useRef<HTMLDivElement>(null);
    const [isDragging, setIsDragging] = useState(false);
    const [localDragVolume, setLocalDragVolume] = useState<number | null>(null);
    const currentVolume = localDragVolume !== null ? localDragVolume : volume;

    const lastUpdateRef = useRef<number>(0);

    const handleUpdateVolume = useCallback((clientY: number) => {
        if (!sliderRef.current) return;
        const rect = sliderRef.current.getBoundingClientRect();
        const height = rect.height;
        const y = clientY - rect.top;
        let percentage = 100 - (y / height) * 100;
        percentage = Math.max(0, Math.min(100, Math.round(percentage)));
        setLocalDragVolume(percentage);
        
        const now = Date.now();
        if (now - lastUpdateRef.current > 32) {
            onVolumeChange(percentage);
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
    }, [isDragging, handleUpdateVolume]);

    const onSliderKey = (e: React.KeyboardEvent) => {
        const step = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 5 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -5
            : e.key === 'PageUp' ? 20 : e.key === 'PageDown' ? -20 : e.key === 'Home' ? -100 : e.key === 'End' ? 100 : 0;
        if (!step) return;
        e.preventDefault();
        onVolumeChange(Math.max(0, Math.min(100, volume + step)));
    };

    if (!isOpen) return null;

    return (
        <Modal
            onClose={onClose}
            label={`Volume of ${participantName}`}
            className="modal-panel--bare max-w-[280px] items-center gap-8 select-none"
        >
            {/* Header Info */}
            <div className="text-center space-y-2 pointer-events-none">
                <h2 className="text-4xl font-bold text-white tracking-tight">
                    {currentVolume} <span className="text-white/40 font-light">%</span>
                </h2>
                <p className="text-white/60 text-sm font-medium uppercase tracking-wider">
                    {participantName}
                </p>
            </div>

            <div
                ref={sliderRef}
                role="slider"
                tabIndex={0}
                aria-label={`Volume of ${participantName}`}
                aria-orientation="vertical"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={currentVolume}
                onKeyDown={onSliderKey}
                onMouseDown={handleMouseDown}
                onTouchStart={handleTouchStart}
                className={`relative w-32 h-64 bg-white/10 rounded-3xl overflow-hidden touch-none shadow-2xl border border-white/5 active:scale-[0.98] transition-all duration-200 ${isDragging ? 'cursor-ns-resize' : 'cursor-pointer'}`}
            >
                {/* The Fill Background */}
                <div
                    className="absolute bottom-0 left-0 right-0 bg-primary"
                    style={{ height: `${currentVolume}%` }}
                />

                {/* Glass Effect Overlay */}
                <div className="absolute inset-0 bg-gradient-to-b from-white/10 to-transparent pointer-events-none" />

                {/* Icons inside slider */}
                <div className="absolute inset-0 flex flex-col items-center justify-between p-8 pointer-events-none">
                    <Volume2 className={`w-8 h-8 transition-colors duration-300 ${currentVolume > 50 ? 'text-white' : 'text-white/40'}`} />
                    <VolumeX className={`w-8 h-8 transition-colors duration-300 ${currentVolume === 0 ? 'text-white' : 'text-white/40'}`} />
                </div>
            </div>

            {/* Close Button */}
            <button
                onClick={onClose}
                aria-label="Close"
                className="p-4 rounded-full bg-white/10 hover:bg-white/20 text-white transition-all duration-200 hover:scale-110 active:scale-95 shadow-lg border border-white/10"
            >
                <X className="w-6 h-6" />
            </button>
        </Modal>
    );
}
