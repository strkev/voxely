import { useEffect, useState } from 'react';
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing } from '@/lib/icons';
import { Modal } from '@/components/ui/Modal';
import { getContrastColor } from '@/lib/colors';
import { toast } from '@/lib/toast';
import { formatTime } from '@/components/chat/utils';
import { useFriendsStore } from '@/store/useFriendsStore';
import { useCallsStore, type RecentCall } from '@/store/useCallsStore';

interface CallListModalProps {
    onClose: () => void;
    /** Calls someone back; missing: not possible from here. */
    onCall?: (friendId: string) => void;
    /** Why calling this friend from here is not possible (button greyed out). */
    callDisabledReason?: (friendId: string) => string | undefined;
}

function describe(c: RecentCall): string {
    if (c.outcome === 'answered') return c.incoming ? 'Incoming' : 'Outgoing';
    if (c.outcome === 'declined') return c.incoming ? 'You declined' : 'Declined';
    return c.incoming ? 'Missed' : 'No answer';
}

/**
 * Calls in a row with the same person, outcome and day become one line; it
 * shows the newest of them.
 */
function groupCalls(calls: RecentCall[]): RecentCall[][] {
    const groups: RecentCall[][] = [];
    for (const c of calls) {
        const group = groups[groups.length - 1];
        const last = group?.[0];
        if (last && last.user.id === c.user.id && last.incoming === c.incoming && last.outcome === c.outcome
            && new Date(last.at).toDateString() === new Date(c.at).toDateString()) group.push(c);
        else groups.push([c]);
    }
    return groups;
}

/** Recent calls with how they ended; missed ones stand out and can be called back. */
export function CallListModal({ onClose, onCall, callDisabledReason }: CallListModalProps) {
    const { calls, loaded, fetchCalls, markSeen, clearCalls } = useCallsStore();
    const friends = useFriendsStore(s => s.friends);
    const [confirmClear, setConfirmClear] = useState(false);
    // What was new when the list was opened stays marked while it is open.
    const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());

    useEffect(() => {
        void fetchCalls();
    }, [fetchCalls]);

    useEffect(() => {
        const unseen = calls.filter(c => !c.seen).map(c => c.id);
        if (!unseen.length) return;
        setFresh(prev => new Set([...prev, ...unseen]));
        void markSeen();
    }, [calls, markSeen]);

    const clear = async () => {
        setConfirmClear(false);
        const { error } = await clearCalls();
        if (error) toast.error(error);
    };

    return (
        <Modal title="Calls" onClose={onClose} className="max-w-[420px] overflow-hidden">
            {calls.length === 0 ? (
                <div className="px-6 py-12 text-center">
                    <p className="text-sm font-semibold text-text-main">{loaded ? 'No calls yet' : 'Loading…'}</p>
                    {loaded && <p className="text-xs text-text-muted mt-1">Calls of the last 30 days show up here, also those you missed.</p>}
                </div>
            ) : (
                <>
                    <ul className="max-h-[min(60vh,28rem)] overflow-y-auto p-2">
                        {groupCalls(calls).map(group => {
                            const c = group[0];
                            const isNew = group.some(x => fresh.has(x.id));
                            const missed = c.incoming && c.outcome === 'missed';
                            const Icon = missed ? PhoneMissed : c.incoming ? PhoneIncoming : PhoneOutgoing;
                            const friend = friends.find(f => f.id === c.user.id);
                            const color = c.user.avatarColor || '#FF5A5F';
                            const reason = callDisabledReason?.(c.user.id);
                            return (
                                <li key={c.id} className="flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-tint">
                                    <div
                                        className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-xs font-bold"
                                        style={{ backgroundColor: color, color: getContrastColor(color) }}
                                        aria-hidden="true"
                                    >
                                        {c.user.name.charAt(0).toUpperCase()}
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <p className={`flex items-center gap-1.5 text-sm ${isNew ? 'font-bold' : 'font-medium'} ${missed ? 'text-danger' : 'text-text-main'}`}>
                                            <span className="truncate">{c.user.name}</span>
                                            {group.length > 1 && <span className="shrink-0 tabular-nums" aria-label={`${group.length} calls`}>({group.length})</span>}
                                            {isNew && <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-primary" aria-label="New" />}
                                        </p>
                                        <p className="flex items-center gap-1 text-xs text-text-muted">
                                            <Icon className={`w-3 h-3 shrink-0 ${missed ? 'text-danger' : ''}`} />
                                            {describe(c)} · {formatTime(c.at)}
                                        </p>
                                    </div>
                                    {onCall && friend && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                onClose();
                                                onCall(c.user.id);
                                            }}
                                            disabled={!!reason}
                                            title={reason ?? 'Call'}
                                            aria-label={reason ? `Call ${c.user.name}: ${reason}` : `Call ${c.user.name}`}
                                            className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-primary hover:bg-primary/10 disabled:opacity-35 disabled:cursor-not-allowed"
                                        >
                                            <Phone className="w-4 h-4" />
                                        </button>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                    <div className="flex items-center justify-between gap-2 min-h-12 px-5 py-2 border-t border-line-subtle text-xs text-text-muted">
                        <span>{confirmClear ? 'Clear your list?' : 'Last 30 days'}</span>
                        {confirmClear ? (
                            <span className="flex gap-1">
                                <button type="button" onClick={() => setConfirmClear(false)} className="h-8 px-3 rounded-lg font-semibold hover:bg-tint">Cancel</button>
                                <button type="button" onClick={clear} className="h-8 px-3 rounded-lg font-semibold text-danger hover:bg-tint">Clear</button>
                            </span>
                        ) : (
                            <button type="button" onClick={() => setConfirmClear(true)} className="h-8 px-3 rounded-lg font-semibold hover:bg-tint hover:text-text-main">Clear list</button>
                        )}
                    </div>
                </>
            )}
        </Modal>
    );
}
