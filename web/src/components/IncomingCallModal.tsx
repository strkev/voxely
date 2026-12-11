import React, { useEffect } from 'react';
import { useFriendsStore } from '@/store/useFriendsStore';
import { useFriends } from '@/components/FriendsProvider';
import { useSettingsStore } from '@/store/useSettingsStore';
import { motion, AnimatePresence } from '@/lib/motion';
import { Phone, PhoneOff } from '@/lib/icons';
import { playSound } from '@/lib/sounds';
import { Modal } from '@/components/ui/Modal';

export const IncomingCallModal: React.FC = () => {
    const { soundVolume, soundsEnabled } = useSettingsStore();
    const { incomingCall, outgoingCall, clearOutgoingCall, clearIncomingCall, friends } = useFriendsStore();
    const callee = outgoingCall ? friends.find(f => f.id === outgoingCall.recipientId) : undefined;
    // Calls placed from inside a room show as a tile there (CallingTile).
    const showOutgoing = !!outgoingCall && !outgoingCall.roomId;
    // Ring back only while it actually rings.
    const ringing = !!incomingCall || (!!outgoingCall && !outgoingCall.outcome);
    const { respondToCall, terminateCall } = useFriends();

    // Safety net: the server ends unanswered calls after 2 minutes. Should
    // that event get lost (e.g. connection drop), stop ringing locally too.
    useEffect(() => {
        if (!incomingCall) return;
        const t = setTimeout(clearIncomingCall, 125_000);
        return () => clearTimeout(t);
    }, [incomingCall, clearIncomingCall]);

    // Play ringing sound
    useEffect(() => {
        if (!soundsEnabled || !ringing) return;

        // Try to resume context if suspended
        const ac = typeof window !== 'undefined' ? (window as unknown as { AudioContext: typeof AudioContext; webkitAudioContext: typeof AudioContext }).AudioContext || (window as unknown as { AudioContext: typeof AudioContext; webkitAudioContext: typeof AudioContext }).webkitAudioContext : null;
        if (ac) {
            import('@/lib/sounds').then(({ getSharedAudioContext }) => {
                getSharedAudioContext();
            });
        }

        // Play immediate
        playSound('call', soundVolume);

        // Repeat every 2.5 seconds
        const interval = setInterval(() => {
            playSound('call', soundVolume);
        }, 2000);

        return () => clearInterval(interval);
    }, [ringing, soundsEnabled, soundVolume]);

    if (!incomingCall && !showOutgoing) return null;

    return (
        // Not dismissable: a call is answered, declined or cancelled with its buttons.
        <Modal
            layer="call"
            label={incomingCall ? 'Incoming call' : 'Outgoing call'}
            backdropClassName="bg-black/60"
            className="modal-panel--bare items-center max-w-md"
        >
            <AnimatePresence mode="wait">
                {incomingCall && (
                    <motion.div
                        initial={{ scale: 0.9, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0.9, opacity: 0 }}
                        className="bg-raised w-full max-w-md rounded-3xl shadow-2xl overflow-hidden border border-line-subtle"
                    >
                        <div className="p-8 flex flex-col items-center">
                            {/* Animated Avatar */}
                            <div className="relative mb-6">
                                <motion.div
                                    animate={{
                                        scale: [1, 1.2, 1],
                                        opacity: [0.3, 0.6, 0.3],
                                    }}
                                    transition={{
                                        duration: 2,
                                        repeat: Infinity,
                                        ease: "easeInOut"
                                    }}
                                    className="absolute inset-0 rounded-full"
                                    style={{ backgroundColor: incomingCall.caller.avatarColor }}
                                />
                                <div 
                                    className="relative w-24 h-24 rounded-full flex items-center justify-center text-3xl font-bold text-white shadow-xl border-4 border-raised"
                                    style={{ backgroundColor: incomingCall.caller.avatarColor }}
                                >
                                    {incomingCall.caller.name.charAt(0).toUpperCase()}
                                </div>
                            </div>

                            <h2 className="text-2xl font-bold text-text-main mb-1 text-center">
                                {incomingCall.participants.length + 1 > 1 
                                    ? `${incomingCall.participants.length + 1} in room` 
                                    : "Waiting for you"}
                            </h2>
                            <p className="text-text-faint text-center mb-6">
                                {incomingCall.caller.name} is inviting you
                            </p>

                            <p className="text-text-faint text-center mb-8">
                                {incomingCall.participants.length + 1 > 1 
                                    ? "Would you like to join the room?" 
                                    : "Would you like to join?"}
                            </p>

                            <div className="flex gap-4 w-full">
                                <button
                                    onClick={() => respondToCall(incomingCall.caller.id, false)}
                                    className="flex-1 flex items-center justify-center gap-2 bg-danger-strong hover:bg-danger-strong-hover text-white font-semibold py-4 rounded-xl transition-all active:scale-95 shadow-lg shadow-danger-strong/20"
                                >
                                    <PhoneOff size={24} />
                                    Decline
                                </button>
                                <button
                                    onClick={() => respondToCall(incomingCall.caller.id, true)}
                                    className="flex-1 flex items-center justify-center gap-2 bg-success-strong hover:bg-success-strong-hover text-white font-semibold py-4 rounded-xl transition-all active:scale-95 shadow-lg shadow-success-strong/20"
                                >
                                    <Phone size={24} />
                                    Accept
                                </button>
                            </div>
                        </div>
                    </motion.div>
                )}

                {outgoingCall && showOutgoing && !incomingCall && (
                    <motion.div
                        initial={{ scale: 0.9, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0.9, opacity: 0 }}
                        className="bg-raised w-full max-w-sm rounded-3xl shadow-2xl overflow-hidden border border-line-subtle"
                    >
                        <div className="pt-14 pb-10 px-8 flex flex-col items-center">
                            <div className="relative mb-6">
                                <motion.div
                                    animate={{
                                        scale: [1, 1.2, 1],
                                        opacity: [0.1, 0.2, 0.1],
                                    }}
                                    transition={{
                                        duration: 2,
                                        repeat: Infinity,
                                        ease: "easeInOut"
                                    }}
                                    className="absolute -inset-4 bg-primary/20 rounded-full"
                                />
                                <div className="w-20 h-20 bg-primary rounded-full flex items-center justify-center text-white shadow-xl ring-4 ring-raised">
                                    <Phone size={32} />
                                </div>
                            </div>

                            <h2 className="text-xl font-bold text-text-main mb-2 text-center">
                                Calling{callee ? ` ${callee.name}` : ''}...
                            </h2>
                            <p className="text-sm text-text-muted mb-6 text-center">
                                {outgoingCall.via === 'push'
                                    ? 'Offline – a notification was sent to their devices.'
                                    : '\u00a0'}
                            </p>

                            <button
                                onClick={() => {
                                    terminateCall(outgoingCall.recipientId);
                                    clearOutgoingCall();
                                }}
                                className="w-full flex items-center justify-center gap-2 bg-surface-3 hover:bg-surface-4 text-text-main font-semibold py-4 rounded-xl transition-all active:scale-95 border border-line-subtle"
                            >
                                <PhoneOff size={20} />
                                Cancel
                            </button>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </Modal>
    );
};
