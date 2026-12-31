import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, ModalBody } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Download, Trash2, TriangleAlert } from '@/lib/icons';
import { openGroupChat, type ChatStorage } from '@/lib/e2ee/group-chat';
import { logger } from '@/lib/log';
import { realtime } from '@/lib/realtime';
import { toast } from '@/lib/toast';
import { STORAGE_WARN, friendIn, storageLow, useGroupsStore, type Group } from '@/store/useGroupsStore';
import { formatFileSize } from './utils';

const log = logger('chat-storage');

/** From here on the bar is red. */
const NEARLY_FULL = 0.89;
const REFRESH_MS = 1500;
const MAX_DAYS = 3650;

/** On a chat's settings button: its storage fills up. */
export function StorageBadge({ chat }: { chat: Group | undefined }) {
    if (!chat || !storageLow(chat)) return null;
    return (
        <span role="img" title="The storage of this chat is filling up" aria-label="Storage is filling up" className="absolute -top-2 -right-2 flex rounded-full bg-surface p-px pointer-events-none">
            <TriangleAlert className="w-3 h-3 text-meter-amber" />
        </span>
    );
}

/** What the chat takes up on the server, kept up to date while this is on screen. */
function useChatStorage(chat: Group, userId: string) {
    const [storage, setStorage] = useState<ChatStorage | null>(null);
    const [failed, setFailed] = useState(false);
    const load = useCallback(async () => {
        try {
            const keys = await openGroupChat(chat.id, userId);
            if (!keys) throw new Error('no keys');
            const s = await keys.storage();
            setStorage(s);
            setFailed(false);
            useGroupsStore.getState().setStorageUsed(chat.id, s.used);
        } catch (err) {
            log.warn('storage', err);
            setFailed(true);
        }
    }, [chat.id, userId]);
    useEffect(() => {
        void load();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const soon = (d?: { groupId?: string }) => {
            if (d?.groupId !== undefined && d.groupId !== chat.id) return;
            timer ??= setTimeout(() => {
                timer = undefined;
                void load();
            }, REFRESH_MS);
        };
        const offs = ['chat:message', 'chat:update', 'chat:response', 'chat:purged', 'groups:changed', 'reconnect'].map(e => realtime.on(e, soon));
        return () => {
            clearTimeout(timer);
            offs.forEach(off => off());
        };
    }, [chat.id, load]);
    return { storage, failed, reload: load };
}

/**
 * How full a chat is: blue, from 70 % on amber, from 90 % on the brand red. What
 * deleting would free is already greyed out.
 */
export function StorageBar({ used, limit, freed }: { used: number; limit: number; freed: number }) {
    const share = Math.min(1, used / limit);
    const goes = used ? Math.min(1, freed / used) : 0;
    const color = share > NEARLY_FULL ? 'bg-primary' : share > STORAGE_WARN ? 'bg-meter-amber' : 'bg-meter-blue';
    return (
        <div
            role="meter"
            aria-label="Chat storage"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(share * 100)}
            aria-valuetext={`${formatFileSize(used)} of ${formatFileSize(limit)}`}
            className="h-3 rounded-full bg-tint-strong overflow-hidden"
        >
            <div data-filled className="h-full flex rounded-full overflow-hidden transition-[width] duration-500" style={{ width: `${share * 100}%`, minWidth: used ? '0.75rem' : 0 }}>
                <div data-kept className={`h-full transition-[flex-basis] duration-300 ${color}`} style={{ flexBasis: `${(1 - goes) * 100}%` }} />
                <div data-freed className="h-full flex-1 bg-text-faint/60" />
            </div>
        </div>
    );
}

/** Storage of a stored chat, with export and deleting old messages. */
export function ChatStorageSection({ chat, userId, onExport }: { chat: Group; userId: string; onExport: () => void }) {
    const { storage, failed, reload } = useChatStorage(chat, userId);
    const [days, setDays] = useState('30');
    const [asking, setAsking] = useState(false);
    const canDelete = chat.kind === 'direct' || chat.myRole !== 'member';
    if (!storage) {
        return failed
            ? <p className="text-xs text-text-muted px-1">The storage of this chat could not be loaded.</p>
            : <div className="h-28 rounded-2xl border border-line-subtle bg-surface-2 animate-pulse" />;
    }
    const n = Math.floor(Number(days));
    const valid = days.trim() !== '' && n >= 1 && n <= MAX_DAYS;
    const freed = valid && canDelete ? storage.ages.reduce((sum, a) => (a.days >= n ? sum + a.bytes : sum), 0) : 0;
    const share = storage.used / storage.limit;
    const low = share > STORAGE_WARN;
    return (
        <div className="rounded-2xl border border-line-subtle bg-surface-2 p-4 flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-3">
                <h4 className="text-sm font-bold text-text-main flex items-center gap-1.5">
                    Storage
                    {low && <TriangleAlert className="w-4 h-4 self-center text-meter-amber" aria-label="Filling up" />}
                </h4>
                <span className="text-xs text-text-muted tabular-nums">{formatFileSize(storage.used)} of {formatFileSize(storage.limit)}</span>
            </div>
            <StorageBar used={storage.used} limit={storage.limit} freed={freed} />
            {low && (
                <p className="text-xs text-text-main">
                    {share >= 1
                        ? 'This chat is full: nobody can write until old messages are deleted.'
                        : 'This chat is almost full. Export it if you want a copy, then delete old messages.'}
                </p>
            )}
            {canDelete ? (
                <>
                    <label className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text-main">
                        Delete data older than
                        <input
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={MAX_DAYS}
                            value={days}
                            onInput={e => setDays(e.currentTarget.value)}
                            aria-label="Days"
                            className="w-16 h-8 px-2 rounded-lg border border-line bg-surface text-sm text-center tabular-nums focus:border-primary"
                        />
                        days
                    </label>
                    <p className="-mt-1 text-xs text-text-muted" aria-live="polite">
                        {!valid ? `Enter 1 to ${MAX_DAYS} days` : freed ? <>Frees <strong className="font-semibold text-text-main">{formatFileSize(freed)}</strong> (greyed out above)</> : 'Nothing is that old'}
                    </p>
                    <div className="flex gap-2">
                        <Button variant="secondary" size="compact" className="flex-1" onClick={onExport}><Download className="w-4 h-4" /> Export</Button>
                        <Button variant="danger-outline" size="compact" className="flex-1" disabled={!freed} onClick={() => setAsking(true)}><Trash2 className="w-4 h-4" /> Delete</Button>
                    </div>
                </>
            ) : (
                <p className="text-xs text-text-muted">The group&apos;s admins can delete old messages.</p>
            )}
            {asking && <PurgeDialog chat={chat} userId={userId} days={n} freed={freed} onClose={() => { setAsking(false); void reload(); }} />}
        </div>
    );
}

function PurgeDialog({ chat, userId, days, freed, onClose }: { chat: Group; userId: string; days: number; freed: number; onClose: () => void }) {
    const [busy, setBusy] = useState(false);
    // The amount as it was when asked.
    const amount = useRef(freed);
    const run = async () => {
        setBusy(true);
        try {
            const keys = await openGroupChat(chat.id, userId, friendIn(chat, userId));
            if (!keys) throw new Error('Sign in again to unlock your chats on this device');
            await keys.purge(days);
            toast.success(`${formatFileSize(amount.current)} freed`);
            onClose();
        } catch (err) {
            toast.error((err as Error).message);
            setBusy(false);
        }
    };
    return (
        <Modal title={`Delete data older than ${days} day${days === 1 ? '' : 's'}?`} onClose={onClose} layer="nested">
            <ModalBody className="flex flex-col gap-4">
                <p className="text-sm text-text-main">
                    {formatFileSize(amount.current)} of messages, polls and cards are deleted for {chat.kind === 'direct' ? 'both of you' : 'everyone in the group'}. This cannot be undone. To keep a copy, export the chat first.
                </p>
                <div className="flex gap-2">
                    <Button variant="secondary" size="md" className="flex-1" onClick={onClose}>Cancel</Button>
                    <Button variant="danger" size="md" className="flex-1" disabled={busy} onClick={() => void run()}>Delete</Button>
                </div>
            </ModalBody>
        </Modal>
    );
}
