import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { toast } from '@/lib/toast';
import { Check, Copy, Link2, Loader2, UserPlus } from '@/lib/icons';
import { Button } from '@/components/ui/Button';
import { Modal, ModalBody } from '@/components/ui/Modal';
import { useKeyManager } from '@/lib/livekit-react';
import { useKeyState } from '@/components/room/EncryptionSidebar';

/** Lets people without an account into this call by a one-time link. */
export function GuestInviteButton({ roomId, isGroup }: { roomId: string; isGroup: boolean }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button
                onClick={() => setOpen(true)}
                aria-haspopup="dialog"
                title="Invite a guest without an account"
                aria-label="Invite a guest without an account"
                className="shrink-0 flex items-center justify-center h-[42px] w-[42px] rounded-2xl text-text-main transition-all duration-150 backdrop-blur-md shadow-sm border bg-glass hover:bg-surface hover:text-primary border-glass-line hover:border-primary/40"
            >
                <UserPlus className="w-4 h-4" />
            </button>
            {open && <GuestInviteModal roomId={roomId} isGroup={isGroup} onClose={() => setOpen(false)} />}
        </>
    );
}

function GuestInviteModal({ roomId, isGroup, onClose }: { roomId: string; isGroup: boolean; onClose: () => void }) {
    const members = useKeyState(useKeyManager()).members;
    const guests = [...new Map(members.filter(m => m.guest).map(m => [m.userId, m])).values()];
    const [link, setLink] = useState('');
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState(false);
    const [error, setError] = useState('');
    const input = useRef<HTMLInputElement>(null);

    const create = async () => {
        setBusy(true);
        setError('');
        setCopied(false);
        const r = await api<{ link: string }>(`/api/rooms/${roomId}/guest-links`, { method: 'POST' });
        setBusy(false);
        if (r.ok) setLink(r.data.link);
        else setError(r.data.error ?? 'Could not create a link');
    };

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            input.current?.select();
            setError('Copying failed. The link is selected, copy it by hand.');
        }
    };

    const remove = async (id: string) => {
        const r = await api(`/api/rooms/${roomId}/guests/${id}`, { method: 'DELETE' });
        if (!r.ok) toast.error(r.data.error ?? 'Could not remove the guest');
    };

    return (
        <Modal title="Invite a guest" onClose={onClose}>
            <ModalBody className="space-y-4">
                <p className="text-sm text-text-muted leading-relaxed">
                    Someone without an account can join this call with a link. Each link lets in one person, once,
                    and stops working when the call ends.
                    {isGroup && ' Guests are only in the call: they see neither the group chat nor its files.'}
                </p>
                {link && (
                    <div className="flex gap-2">
                        <input
                            ref={input}
                            readOnly
                            value={link}
                            aria-label="Guest link"
                            onFocus={e => e.currentTarget.select()}
                            className="min-w-0 flex-1 h-11 px-3 rounded-xl border border-line bg-surface-2 text-sm text-text-main focus:outline-none focus:border-primary"
                        />
                        <Button size="md" onClick={copy}>
                            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                            {copied ? 'Copied' : 'Copy'}
                        </Button>
                    </div>
                )}
                <Button size="md" variant={link ? 'secondary' : 'primary'} className="w-full" onClick={create} disabled={busy}>
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
                    {link ? 'Create a link for another guest' : 'Create guest link'}
                </Button>
                {error && <div role="alert" className="p-3 bg-danger-soft text-danger rounded-xl text-xs text-center">{error}</div>}
                {guests.length > 0 && (
                    <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted mb-2">Guests in this call</h3>
                        <ul className="space-y-2">
                            {guests.map(g => (
                                <li key={g.userId} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-line-subtle bg-surface-2">
                                    <span className="text-sm font-medium text-text-main truncate">{g.name}</span>
                                    <Button size="compact" variant="danger-outline" onClick={() => remove(g.userId)} aria-label={`Remove ${g.name}`}>Remove</Button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </ModalBody>
        </Modal>
    );
}
