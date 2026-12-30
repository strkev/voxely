import React from 'react';
import { useRouter } from '@/lib/router';
import { AlertCircle } from '@/lib/icons';
import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/store/useAuthStore';
import { leaveAsGuest } from '@/lib/guest';

const MESSAGES: Record<string, { title: string; text: string }> = {
    connection: { title: 'Connection Failed', text: 'Could not connect to the room. Please check your connection and try again.' },
    not_found: { title: 'Room not found', text: 'This room does not exist (anymore). Pick a room on the dashboard or create a new one.' },
    forbidden: { title: 'No access', text: 'This room is private. Ask someone inside to invite you, or a group admin to add you.' },
    removed: { title: 'You left this group', text: 'You are no longer a member of this group, or the group was deleted.' },
    unsupported: { title: 'Browser not supported', text: 'End-to-end encryption needs a secure (HTTPS) connection and a current browser.' },
};

export function ConnectionError({ onRetry, reason = 'connection' }: { onRetry: () => void; reason?: string }) {
    const msg = MESSAGES[reason] ?? MESSAGES.connection;
    const router = useRouter();
    const isGuest = useAuthStore(s => !!s.guestRoomId);
    
    return (
        <div className="flex-1 flex items-center justify-center min-h-[50vh] px-4">
            <div className="bg-surface shadow-flat border border-line-subtle rounded-2xl p-8 max-w-md w-full text-center flex flex-col items-center gap-4">
                <div className="w-14 h-14 bg-danger-soft text-primary rounded-full flex items-center justify-center">
                    <AlertCircle className="w-7 h-7" />
                </div>
                <h2 className="text-xl font-semibold text-text-main">{msg.title}</h2>
                <p className="text-sm text-text-muted">{msg.text}</p>
                <div className="flex gap-3 w-full mt-2">
                    <Button variant="secondary" size="md" className="flex-1" onClick={() => (isGuest ? void leaveAsGuest() : router.push('/dashboard'))}>
                        {isGuest ? 'Leave' : 'Dashboard'}
                    </Button>
                    <Button size="md" className="flex-1" onClick={onRetry}>Retry</Button>
                </div>
            </div>
        </div>
    );
}
