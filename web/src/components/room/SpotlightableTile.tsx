import React, { useEffect, useState, useCallback, useRef } from 'react';
import { ConnectionQualityBars } from './ConnectionQuality';
import {
    ParticipantTile,
    useIsSpeaking,
    useIsMuted,
    useRoomContext,
    TrackReferenceOrPlaceholder,
} from '@/lib/livekit-react';
import { Track, RemoteAudioTrack, RemoteTrackPublication, RoomEvent, ParticipantEvent, TrackEvent } from 'livekit-client';
import {
    Mic,
    MicOff,
    Pin,
    EyeOff,
    Expand,
    Shrink,
    Play,
    Volume2,
    VolumeX
} from '@/lib/icons';
import { VolumeModal, VolumePopover, VOLUME_DEFAULT } from './VolumeModal';
import { useCompactUI } from '@/hooks/useRoomHooks';
import { useSettingsStore } from '@/store/useSettingsStore';
import { VOICE_LEVELLING_SUPPORTED } from '@/lib/audio-playback';
import { useAuthStore } from '@/store/useAuthStore';
import { useUIStore } from '@/store/useUIStore';
import { useFriendsStore } from '@/store/useFriendsStore';
import { getContrastColor } from '@/lib/colors';
import { logger } from '@/lib/log';

const log = logger('tile');

interface SpotlightableTileProps {
    trackRef?: TrackReferenceOrPlaceholder;
    isSpotlit?: boolean;
    isAnythingSpotlit?: boolean;
    onSpotlight?: (t: TrackReferenceOrPlaceholder | null) => void;
}

export function SpotlightableTile({
    trackRef,
    isSpotlit = false,
    onSpotlight,
}: SpotlightableTileProps) {

    const room = useRoomContext();
    const isSpeaking = useIsSpeaking(trackRef?.participant ?? undefined);
    const isScreenShare = trackRef?.source === Track.Source.ScreenShare;

    const participantName = trackRef?.participant?.name || trackRef?.participant?.identity || '';
    const initial = participantName.charAt(0).toUpperCase();
    const isCameraTrack = trackRef?.source === Track.Source.Camera;
    const isMicMuted = useIsMuted({ participant: trackRef?.participant, source: Track.Source.Microphone } as TrackReferenceOrPlaceholder);
    const isTrackMuted = useIsMuted(trackRef as TrackReferenceOrPlaceholder);

    const localUser = useAuthStore(s => s.user);
    const friends = useFriendsStore(s => s.friends);
    let userColor = '#FF5A5F';

    const participantVolumes = useSettingsStore(s => s.participantVolumes);
    const setParticipantVolume = useSettingsStore(s => s.setParticipantVolume);
    const volumeKey = `${trackRef?.participant?.identity ?? ''}-${trackRef?.source ?? ''}`;

    const volume = participantVolumes[volumeKey] ?? VOLUME_DEFAULT;
    // "Even out volume" sets voices (not shared screen audio) to one level:
    // then the slider sets everyone at once and only "Mute for me" is per
    // person; the per-person value waits until levelling is off again.
    const levelled = useSettingsStore(s => s.voiceLevelling) && VOICE_LEVELLING_SUPPORTED && !isScreenShare;
    const levelledVolume = useSettingsStore(s => s.levelledVolume);
    const setLevelledVolume = useSettingsStore(s => s.setLevelledVolume);
    const compactUI = useCompactUI();

    const hiddenTracks = useSettingsStore(s => s.hiddenTracks);
    const toggleHiddenTrack = useSettingsStore(s => s.toggleHiddenTrack);
    const isWatching = !hiddenTracks[volumeKey];

    // Shared, not kept in the tile: pinning someone or minimising the call
    // builds new tiles, which must not make a muted person audible again.
    const isLocallyMuted = useUIStore(s => !!s.mutedForMe[volumeKey]);
    const setMutedForMe = useUIStore(s => s.setMutedForMe);
    const setIsLocallyMuted = (muted: boolean) => setMutedForMe(volumeKey, muted);
    const containerRef = useRef<HTMLDivElement>(null);
    const [isFullScreen, setIsFullScreen] = useState(false);
    const [showVolumeModal, setShowVolumeModal] = useState(false);
    const volumeLabel = isScreenShare ? `${participantName} (Screen Share)` : participantName;
    const handleVolumeChange = (val: number) => {
        setParticipantVolume(volumeKey, val);
        if (val > 0 && isLocallyMuted) setIsLocallyMuted(false);
        if (val === 0 && !isLocallyMuted) setIsLocallyMuted(true);
    };

    const toggleMute = () => {
        if (isLocallyMuted || volume === 0) {
            setIsLocallyMuted(false);
            if (volume === 0) setParticipantVolume(volumeKey, VOLUME_DEFAULT);
        } else {
            setIsLocallyMuted(true);
        }
    };

    useEffect(() => {
        const participant = trackRef?.participant;
        if (!participant || participant.isLocal) return;

        const targetVol = (isLocallyMuted || !isWatching || volume === 0) ? 0 : (levelled ? levelledVolume : volume) / 100;
        const targetSource = isScreenShare ? Track.Source.ScreenShareAudio : Track.Source.Microphone;

        const sync = () => {
            const pubs = Array.from(participant.audioTrackPublications.values());
            pubs.forEach(pub => {
                const track = pub.track;
                if (!track || pub.source !== targetSource) return;
                if (track.kind === Track.Kind.Audio && track instanceof RemoteAudioTrack) {
                    try {
                        track.setVolume(targetVol);
                    } catch {
                        // Without Web Audio (no AudioContext yet) the element's volume caps at 100 %.
                        track.setVolume(Math.min(1, targetVol));
                    }
                }
            });
        };

        // LiveKit rebuilds its volume node when it re-attaches a track or
        // gets a new AudioContext, and forgets a volume of 0 then ("Mute for
        // me"). Apply again right after that: the event comes before the
        // rebuild, hence the timeout.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const later = () => {
            clearTimeout(timer);
            timer = setTimeout(sync, 0);
        };
        const tracks = new Set<RemoteAudioTrack>();
        const watch = () => {
            for (const pub of participant.audioTrackPublications.values()) {
                const track = pub.track;
                if (track instanceof RemoteAudioTrack && !tracks.has(track)) {
                    tracks.add(track);
                    track.on(TrackEvent.ElementAttached, later);
                }
            }
        };
        const onSubscribed = () => {
            watch();
            later();
        };
        watch();
        sync();
        participant.on(ParticipantEvent.TrackSubscribed, onSubscribed);
        room.on(RoomEvent.AudioPlaybackStatusChanged, later);

        return () => {
            clearTimeout(timer);
            participant.off(ParticipantEvent.TrackSubscribed, onSubscribed);
            room.off(RoomEvent.AudioPlaybackStatusChanged, later);
            for (const track of tracks) track.off(TrackEvent.ElementAttached, later);
        };
    }, [volume, isLocallyMuted, trackRef?.participant, isWatching, isScreenShare, room, levelled, levelledVolume]);

    // Handle FullScreen changes
    useEffect(() => {
        const handleFSChange = () => {
            setIsFullScreen(!!document.fullscreenElement);
        };
        document.addEventListener('fullscreenchange', handleFSChange);
        return () => document.removeEventListener('fullscreenchange', handleFSChange);
    }, []);

    const toggleFullScreen = useCallback((e: React.MouseEvent) => {
        e.stopPropagation();
        if (!containerRef.current) return;
        if (!document.fullscreenElement) {
            containerRef.current.requestFullscreen().catch(err => {
                log.warn(`Error attempting to enable full-screen mode: ${err.message}`);
            });
        } else {
            document.exitFullscreen();
        }
    }, []);

    // Bandwidth saving: Toggle subscription
    useEffect(() => {
        const pub = trackRef?.publication;
        if (!pub || pub.isLocal || !(pub instanceof RemoteTrackPublication)) return;

        pub.setSubscribed(isWatching);
    }, [isWatching, trackRef?.publication]);

    // Get color for other participants from metadata
    try {
        if (trackRef?.participant?.metadata) {
            const meta = JSON.parse(trackRef.participant.metadata);
            if (meta.avatarColor) userColor = meta.avatarColor;
        }
    } catch { /* ignore */ }

    // Color from friends store overrides metadata
    if (!trackRef?.participant?.isLocal && trackRef?.participant?.identity) {
        const friend = friends.find(f => f.id === trackRef.participant!.identity);
        if (friend?.avatarColor) {
            userColor = friend.avatarColor;
        }
    }

    // Own color directly from AuthStore
    if (trackRef?.participant?.isLocal && localUser?.avatarColor) {
        userColor = localUser.avatarColor;
    }

    return (
        <div
            ref={containerRef}
            data-tile-person={isScreenShare ? undefined : trackRef?.participant?.identity}
            className={`relative w-full h-full group rounded-video transition-shadow duration-200 ${isScreenShare ? 'lk-screen-share-tile' : ''} ${isFullScreen ? 'bg-black rounded-none flex items-center justify-center' : ''}`}
            style={{
                containerType: 'inline-size',
                '--user-color': userColor
            } as React.CSSProperties}
        >
            {(isCameraTrack || !isWatching) && (
                <div className={`absolute inset-0 flex items-center justify-center z-0 rounded-video overflow-hidden bg-surface border border-line-subtle ${isFullScreen ? 'rounded-none border-0' : ''}`}>
                    <div
                        className={`w-[32%] max-w-[120px] min-w-[40px] aspect-square rounded-full flex items-center justify-center font-bold shadow-md transition-all duration-500 ${isSpeaking ? 'avatar-speaking' : ''} pointer-events-none`}
                        style={{
                            fontSize: 'clamp(18px, 12cqw, 54px)',
                            backgroundColor: userColor,
                            color: getContrastColor(userColor)
                        }}
                    >
                        {initial}
                    </div>

                    {!isWatching && isScreenShare && (
                        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-5 bg-black/40 backdrop-blur-md rounded-video">
                            <h3 className="text-white text-xl font-bold tracking-tight drop-shadow-md mb-1">{participantName}</h3>

                            <button
                                onClick={(e) => { e.stopPropagation(); toggleHiddenTrack(volumeKey, false); }}
                                className="shrink-0 flex items-center gap-2 bg-glass hover:bg-surface border border-glass-line hover:border-primary/40 text-text-main hover:text-primary rounded-2xl px-6 py-2.5 text-sm font-medium transition-all duration-150 backdrop-blur-md shadow-sm pointer-events-auto"
                            >
                                <Play className="w-4 h-4 fill-current" />
                                <span>Watch</span>
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* LIVEKIT TILE. */}
            {isWatching && (
                <div className={`relative w-full h-full z-10 lk-custom-tile-wrapper ${isTrackMuted && !isScreenShare ? 'is-muted' : ''} ${isFullScreen ? 'flex items-center justify-center w-full max-w-full max-h-full' : ''}`}>
                    {trackRef && <ParticipantTile trackRef={trackRef} />}

                    {/* Custom Participant Name & Status Badge */}
                    <div data-tile-name className="absolute bottom-2 left-2 z-20 flex items-center gap-1.5 backdrop-blur-md pl-2 pr-2.5 py-1 rounded-lg pointer-events-none bg-surface-3/90 shadow-sm">
                        {!isScreenShare && (
                            <div className={`flex items-center justify-center ${isMicMuted ? 'text-primary' : 'text-status-online'}`}>
                                {isMicMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                            </div>
                        )}
                        <span className="text-sm font-semibold truncate max-w-[250px] text-text-main">
                            {participantName}{isScreenShare ? ' screen share' : ''}
                        </span>
                        {!isScreenShare && <ConnectionQualityBars participant={trackRef?.participant} />}
                    </div>
                </div>
            )}

            {/* Top Right Action Buttons — Only visible when watching */}
            {/* Action Bar (Top Right) — Only visible when watching and not focusing another track */}
            {(
                <div data-tile-actions className={`absolute top-2 right-2 z-30 flex flex-row gap-0.5 p-1 items-center bg-black/60 backdrop-blur-md border border-white/10 rounded-xl shadow-xl transition-all duration-300 ${isFullScreen ? 'top-4 right-4 p-1.5 gap-1' : ''} opacity-100 sm:opacity-90 sm:hover:opacity-100`}>
                    {/* Spotlight toggle */}
                    {onSpotlight && !isFullScreen && (
                        <button
                            onClick={(e) => { e.stopPropagation(); onSpotlight(isSpotlit ? null : (trackRef ?? null)); }}
                            title={isSpotlit ? 'Unpin' : 'Pin to spotlight'}
                            className={`p-1.5 rounded-lg transition-all duration-150 ${isSpotlit ? 'bg-primary text-white shadow-sm' : 'text-white/70 hover:bg-white/10 hover:text-white'}`}
                        >
                            <Pin className={`w-4 h-4 ${isSpotlit ? 'fill-white' : ''}`} />
                        </button>
                    )}

                    {/* FullScreen toggle */}
                    <button
                        onClick={toggleFullScreen}
                        title={isFullScreen ? 'Exit full screen' : 'Full screen'}
                        className={`p-1.5 rounded-lg text-white/70 hover:bg-white/10 hover:text-white transition-all duration-150`}
                    >
                        {isFullScreen ? <Shrink className="w-4 h-4" /> : <Expand className="w-4 h-4" />}
                    </button>

                    {/* Stop Watching toggle (only for remote screen shares) */}
                    {isWatching && isScreenShare && !trackRef?.participant?.isLocal && !isFullScreen && (
                        <button
                            onClick={(e) => { e.stopPropagation(); toggleHiddenTrack(volumeKey, true); }}
                            title="Stop Watching"
                            className={`p-1.5 rounded-lg text-white/70 hover:bg-danger-strong/20 hover:text-danger-strong transition-all duration-150`}
                        >
                            <EyeOff className="w-4 h-4" />
                        </button>
                    )}
                </div>
            )}

            {/* Spotlight badge when pinned */}
            {isSpotlit && !isFullScreen && (
                <div data-tile-actions className="absolute top-3 left-3 z-20 flex items-center gap-1.5 bg-primary/90 text-white text-xs font-semibold px-2.5 py-1 rounded-full backdrop-blur-sm pointer-events-none shadow-md">
                    <Pin className="w-3 h-3 fill-white" />
                    Spotlight
                </div>
            )}

            {/* Audio Controls (Volume & Mute) — Only for remote participants */}
            {trackRef?.participant && !trackRef.participant.isLocal && isWatching && !isFullScreen && (
                <div
                    data-tile-actions
                    className={`
                        absolute top-2 left-2 z-20 flex items-center p-1.5 rounded-lg backdrop-blur-md shadow-md transition-opacity duration-200
                        bg-glass border border-glass-line
                        ${isSpotlit ? 'top-10' : ''} 
                        opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 group/volume
                    `}
                    onClick={(e) => e.stopPropagation()} /* Prevent triggering Spotlight on click */
                >
                    <button
                        onClick={() => setShowVolumeModal(true)}
                        className={`hover:text-primary transition-colors focus:outline-none shrink-0 text-text-main`}
                        title={isLocallyMuted || volume === 0 ? "Adjust Volume (Currently Muted)" : "Adjust Volume"}
                    >
                        {isLocallyMuted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                    </button>
                </div>
            )}

            {/* Volume: a dialog on phones, a panel inside the tile on desktop */}
            {compactUI ? (
                <VolumeModal
                    isOpen={showVolumeModal}
                    onClose={() => setShowVolumeModal(false)}
                    volume={levelled ? levelledVolume : volume}
                    onVolumeChange={levelled ? setLevelledVolume : handleVolumeChange}
                    participantName={volumeLabel}
                    muted={isLocallyMuted || (levelled && volume === 0)}
                    onToggleMute={toggleMute}
                    levelled={levelled}
                />
            ) : showVolumeModal && (
                <VolumePopover
                    onClose={() => setShowVolumeModal(false)}
                    volume={levelled ? levelledVolume : volume}
                    muted={isLocallyMuted || (levelled && volume === 0)}
                    onVolumeChange={levelled ? setLevelledVolume : handleVolumeChange}
                    onToggleMute={toggleMute}
                    levelled={levelled}
                    participantName={volumeLabel}
                />
            )}
        </div>
    );
}