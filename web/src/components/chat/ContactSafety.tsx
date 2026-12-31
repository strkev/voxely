import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { ShieldAlert, ShieldCheck } from '@/lib/icons';
import { getAccountKeys } from '@/lib/e2ee/account';
import {
    accountKey, accountSafetyNumber, acknowledgeChange, contactState, contactsVersion, forgetContact, markContactVerified, subscribeContacts, type ContactState,
} from '@/lib/e2ee/contacts';
import { openGroupChat, type ChatMember } from '@/lib/e2ee/group-chat';
import { logger } from '@/lib/log';
import { friendIn, type Group } from '@/store/useGroupsStore';

const log = logger('contact-safety');

/** Follows comparisons made here or in another tab. */
export const useContacts = () => useSyncExternalStore(subscribeContacts, contactsVersion);

/** How it stands with the keys of the members of an open chat (the friend first to worry about). */
export function useMemberKeys(myId: string | undefined, members: ChatMember[]): Record<string, ContactState> {
    useContacts();
    return Object.fromEntries(members.filter(m => myId && m.id !== myId).map(m => [m.id, contactState(myId!, m.id, accountKey(m))]));
}

/** 1:1 chat settings: compare the safety number with the friend once. */
export function ContactSafetySection({ chat, userId, name }: { chat: Group; userId: string; name: string }) {
    useContacts();
    const friendId = friendIn(chat, userId);
    const [data, setData] = useState<{ number: string; key: string } | null | undefined>(undefined);
    useEffect(() => {
        let gone = false;
        (async () => {
            const me = await getAccountKeys(userId);
            const keys = me && await openGroupChat(chat.id, userId);
            const friend = keys?.members.find(m => m.id === friendId);
            const key = friend && accountKey(friend);
            const next = me && friend && key ? { number: await accountSafetyNumber(me, friend), key } : null;
            if (!gone) setData(next);
        })().catch(err => {
            log.warn('safety number', err);
            if (!gone) setData(null);
        });
        return () => {
            gone = true;
        };
    }, [chat.id, friendId, userId]);

    if (!friendId || data === undefined) return null;
    const state = contactState(userId, friendId, data?.key ?? null);
    const warn = state === 'mismatch' || state === 'changed';
    return (
        <section aria-label="Safety number" className={`rounded-2xl border bg-surface-2 p-4 flex flex-col gap-3 ${state === 'mismatch' ? 'border-warning' : 'border-line-subtle'}`}>
            <div className="flex items-center justify-between gap-3">
                <h4 className="text-sm font-bold text-text-main">Safety number</h4>
                {data && <span className={`inline-flex items-center gap-1 text-xs font-semibold ${warn ? 'text-warning' : state === 'verified' ? 'text-success' : 'text-text-muted'}`}>
                    {warn ? <ShieldAlert className="w-4 h-4" /> : state === 'verified' ? <ShieldCheck className="w-4 h-4" /> : null}
                    {warn ? 'Changed' : state === 'verified' ? 'Checked' : 'Not checked yet'}
                </span>}
            </div>
            {!data ? (
                <p className="text-xs text-text-muted">{name} has not set up encryption yet, so there is no number.</p>
            ) : (
                <>
                    <p data-safety-number className="grid grid-cols-4 gap-x-2 gap-y-1.5 rounded-xl bg-surface border border-line-subtle p-3 font-mono text-sm text-center text-text-main tabular-nums select-all">
                        {data.number.split(' ').map((g, i) => <span key={i}>{g}</span>)}
                    </p>
                    <p className="text-xs leading-relaxed text-text-muted">
                        {state === 'mismatch'
                            ? `This is not the number you checked. ${name} may have reset their password, or someone is in between. Nothing is sent until you have compared the new number.`
                            : state === 'verified'
                                ? `You compared it with ${name}. If it ever changes, Voxely warns you on this device and sends nothing until you have checked again.`
                                : `Compare it with ${name} in person or in a call, not in this chat. If both of you see the same digits, nobody is in between, not even the server.`}
                    </p>
                    {state === 'verified' ? (
                        <Button variant="secondary" size="compact" onClick={() => forgetContact(userId, friendId)}>Remove check</Button>
                    ) : (
                        <div className="flex gap-2">
                            {state === 'changed' && <Button variant="secondary" size="compact" className="flex-1" onClick={() => acknowledgeChange(userId, friendId)}>Dismiss</Button>}
                            <Button size="compact" className="flex-1" onClick={() => markContactVerified(userId, friendId, data.key)}>The numbers match</Button>
                        </div>
                    )}
                </>
            )}
        </section>
    );
}

/** On top of the chat when somebody's keys changed. */
export function KeyBanner({ text, action, blocking }: { text: string; action?: { label: string; run: () => void }; blocking: boolean }) {
    return (
        <div role={blocking ? 'alert' : 'status'} className="shrink-0 flex items-center gap-3 px-4 py-2 border-b border-warning-line bg-warning-soft text-xs text-text-main">
            <ShieldAlert className="w-4 h-4 shrink-0 text-warning" />
            <span className="flex-1 min-w-0">{text}</span>
            {action && <button type="button" onClick={action.run} className="shrink-0 font-semibold text-primary hover:underline">{action.label}</button>}
        </div>
    );
}
