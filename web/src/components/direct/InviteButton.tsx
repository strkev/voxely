import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Check, DoorOpen, Mail, Users } from '@/lib/icons';
import { navigate } from '@/lib/router';
import { toast } from '@/lib/toast';
import { useCallStore } from '@/store/useCallStore';
import { useGroupsStore } from '@/store/useGroupsStore';

/**
 * Invites a friend: during a call straight into it; otherwise to a new room
 * or into one of the groups this user manages.
 */
export function InviteButton({ friend, className }: { friend: { id: string; name: string }; className: string }) {
    const inCall = useCallStore(s => !!s.activeRoomId);
    const people = useCallStore(s => s.people);
    const groups = useGroupsStore(s => s.groups);
    const addMember = useGroupsStore(s => s.addMember);
    const [open, setOpen] = useState(false);
    const [invited, setInvited] = useState(false);
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!invited) return;
        const t = setTimeout(() => setInvited(false), 2000);
        return () => clearTimeout(t);
    }, [invited]);
    useEffect(() => {
        if (!open) return;
        const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            setOpen(false);
        };
        document.addEventListener('pointerdown', onDown);
        window.addEventListener('keydown', onKey, true);
        return () => {
            document.removeEventListener('pointerdown', onDown);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [open]);

    const addable = groups.filter(g => g.myRole !== 'member' && !g.members.some(m => m.id === friend.id));

    const newRoom = async () => {
        setOpen(false);
        const res = await api<{ room: { id: string } }>('/api/rooms', { body: {} });
        if (!res.ok) {
            toast.error(res.data.error || 'Could not start the call');
            return;
        }
        // Only someone in the room can invite: sent once we are in (CallPeopleBridge).
        useCallStore.getState().setInviteOnJoin({ roomId: res.data.room.id, friendId: friend.id });
        navigate(`/room/${res.data.room.id}`);
    };
    const toGroup = async (id: string, name: string) => {
        setOpen(false);
        const err = await addMember(id, friend.id);
        if (err) toast.error(err);
        else toast.success(`${friend.name} is now in ${name}`);
    };
    const item = 'w-full flex items-center gap-3 px-4 py-2.5 text-left text-sm text-text-main hover:bg-tint transition-colors';

    return (
        <div ref={ref} className="relative">
            <button
                type="button"
                className={`${className} ${open ? '!text-primary' : ''}`}
                title={!inCall ? 'Invite' : people?.here(friend.id) ? 'Already in this call' : 'Invite to this call'}
                aria-label={inCall ? `Invite ${friend.name} to this call` : `Invite ${friend.name}`}
                aria-haspopup={inCall ? undefined : 'menu'}
                aria-expanded={inCall ? undefined : open}
                disabled={inCall && (!people || people.here(friend.id))}
                onClick={() => {
                    if (!inCall) {
                        setOpen(o => !o);
                        return;
                    }
                    people?.invite(friend.id);
                    setInvited(true);
                }}
            >
                {invited ? <Check className="w-4 h-4 text-success" /> : <Mail className="w-4 h-4" />}
            </button>
            {open && (
                <div role="menu" data-popover-open className="absolute right-0 top-full mt-1 w-60 max-h-80 overflow-y-auto z-30 rounded-2xl border border-line-subtle bg-raised shadow-xl py-1">
                    <button type="button" role="menuitem" className={item} onClick={() => void newRoom()}>
                        <DoorOpen className="w-4 h-4 shrink-0 text-primary" /> To a new call
                    </button>
                    {addable.map(g => (
                        <button key={g.id} type="button" role="menuitem" className={item} onClick={() => void toGroup(g.id, g.name)}>
                            <Users className="w-4 h-4 shrink-0 text-primary" />
                            <span className="truncate">To the group {g.name}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
