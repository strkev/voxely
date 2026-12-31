import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from '@/lib/motion';
import { Mascot } from '@/components/voxy';
import { Lock } from '@/lib/icons';
import { Button } from '@/components/ui/Button';
import { useConnectionState } from '@/lib/livekit-react';
import { ConnectionState } from 'livekit-client';
import { useE2EEReady } from '@/components/room/EncryptionSidebar';

/**
 * Full-screen overlay that shows the Voxy "locking" mascot animation
 * while the room connection + E2EE encryption is being established.
 *
 * Place this INSIDE `<LiveKitRoom>` so that it has access to room context.
 */
/** Joining takes a second or two; after this long something is wrong. */
const SLOW_AFTER_MS = 12_000;

export function SecurityCheckOverlay({ onRetry, onLeave }: { onRetry: () => void; onLeave: () => void }) {
    const connectionState = useConnectionState();

    const isConnected = connectionState === ConnectionState.Connected;
    const e2eeReady = useE2EEReady();
    const isReady = isConnected && e2eeReady;

    const [show, setShow] = useState(true);
    useEffect(() => {
        if (isReady) {
            const timer = setTimeout(() => {
                setShow(false);
            }, 1600);
            return () => clearTimeout(timer);
        }
    }, [isReady]);

    // Keeps trying in the background, but offers a way out.
    const [slow, setSlow] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        setSlow(false);
        if (isReady) return;
        const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
        return () => clearTimeout(timer);
    }, [isReady, attempt]);

    return (
        <AnimatePresence>
            {show && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0, transition: { duration: 0.8, ease: "easeInOut" } }}
                    className="fixed inset-0 z-(--z-blocking) flex items-center justify-center bg-background/80 backdrop-blur-md"
                >
                    <motion.div
                        initial={{ scale: 0.9, y: 20 }}
                        animate={{ scale: 1, y: 0 }}
                        exit={{ scale: 1.1, y: -20, opacity: 0 }}
                        transition={{ type: "spring", damping: 20, stiffness: 200 }}
                        className="flex flex-col items-center gap-6"
                    >
                        {/* Mascot with pulsing glow */}
                        <div className="relative">
                            <Mascot state="locking" trigger="always" className="scale-125" />
                            <motion.div
                                animate={{
                                    opacity: [0.5, 1, 0.5],
                                    scale: [1, 1.05, 1]
                                }}
                                transition={{ duration: 2, repeat: Infinity }}
                                className="absolute -inset-4 bg-primary/10 blur-2xl rounded-full -z-10"
                            />
                        </div>

                        {/* Status text */}
                        <div className="flex flex-col items-center gap-2 text-center">
                            <motion.div
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                transition={{ delay: 0.3 }}
                                className="flex items-center gap-2 text-primary font-bold tracking-widest uppercase text-xs"
                            >
                                <Lock className="w-3 h-3" />
                                End-to-End Encryption
                            </motion.div>
                            <motion.h2
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                transition={{ delay: 0.4 }}
                                className="text-2xl font-bold text-text-main"
                            >
                                {isReady ? 'Connection secured!' : 'Securing your connection...'}
                            </motion.h2>
                            <motion.p
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                transition={{ delay: 0.5 }}
                                className="text-text-muted text-sm max-w-[280px]"
                            >
                                Voxy is establishing a private tunnel for your conversation.
                            </motion.p>
                        </div>

                        {slow && !isReady && (
                            <div role="alert" className="flex flex-col items-center gap-3 text-center">
                                <p className="text-sm text-text-main max-w-[300px]">
                                    {e2eeReady
                                        ? 'This takes longer than usual. Your network may be blocking the call.'
                                        : 'This takes longer than usual. Still waiting for the encryption key from someone in the call.'}
                                </p>
                                <div className="flex gap-3">
                                    <Button size="md" variant="secondary" onClick={onLeave}>Leave</Button>
                                    <Button size="md" onClick={() => { setAttempt(a => a + 1); onRetry(); }}>Try again</Button>
                                </div>
                            </div>
                        )}

                        {/* Progress bar */}
                        <div className="w-64 h-1.5 bg-tint-strong rounded-full overflow-hidden mt-2">
                            <motion.div
                                initial={{ width: "0%" }}
                                animate={{ width: isReady ? "100%" : "70%" }}
                                transition={{
                                    duration: isReady ? 0.5 : 4,
                                    ease: isReady ? "easeOut" : "linear"
                                }}
                                className="h-full bg-primary shadow-[0_0_10px_rgba(235,93,99,0.5)] rounded-full"
                            />
                        </div>
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>
    );
}
