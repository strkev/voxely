import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useGroupsStore, type Group, type GroupMember } from '@/store/useGroupsStore';
import { useFriendsStore } from '@/store/useFriendsStore';
import { useAuthStore } from '@/store/useAuthStore';
import { getContrastColor } from '@/lib/colors';
import { toast } from '@/lib/toast';
import { X, Crown, ShieldCheck, Bell, BellOff, Trash2, LogOut, Plus, Check, Pencil } from '@/lib/icons';

// ── Shared bits ──────────────────────────────────────────────────────────────

/** Same limit as the server (validate.MaxGroupNameLen): keeps the room's top bar short. */
export const GROUP_NAME_MAX = 32;

export function initials(name: string) {
    return name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
}

export function Avatar({ name, color, size = 32 }: { name: string; color?: string; size?: number }) {
    const bg = color || '#EB5D63';
    return (
        <span
            className="shrink-0 inline-flex items-center justify-center rounded-full font-bold text-xs ring-2 ring-surface"
            style={{ width: size, height: size, backgroundColor: bg, color: getContrastColor(bg) }}
            title={name}
        >
            {initials(name)}
        </span>
    );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);

    // The page behind stays put; only the modal's content scrolls.
    useEffect(() => {
        const html = document.documentElement;
        const prev = html.style.overflow;
        html.style.overflow = 'hidden';
        return () => { html.style.overflow = prev; };
    }, []);

    return createPortal(
        <div className="fixed inset-0 z-[2000] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm overscroll-contain" onMouseDown={onClose}>
            <div
                role="dialog"
                aria-modal="true"
                aria-label={title}
                className="bg-raised border border-line-subtle rounded-2xl shadow-xl w-full max-w-md max-h-[calc(100vh-2rem)] flex flex-col animate-in"
                onMouseDown={e => e.stopPropagation()}
            >
                <div className="flex items-center justify-between px-5 pt-5 pb-3">
                    <h2 className="text-lg font-semibold text-text-main truncate">{title}</h2>
                    <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-text-muted hover:bg-tint hover:text-text-main">
                        <X className="w-4 h-4" />
                    </button>
                </div>
                <div className="px-5 pb-5 min-h-0 overflow-y-auto overscroll-contain">{children}</div>
            </div>
        </div>,
        document.body,
    );
}

const inputClass = 'w-full h-11 px-4 rounded-xl border border-line bg-surface text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary/50';
/** Focuses an input once it is mounted (autoFocus does not fire inside portals). */
function useAutoFocus<T extends HTMLElement>() {
    const ref = useRef<T>(null);
    useEffect(() => { ref.current?.focus(); }, []);
    return ref;
}

const primaryBtn = 'h-11 px-4 rounded-xl bg-primary text-white text-sm font-semibold hover:bg-primary-hover disabled:opacity-50 transition-colors';

// ── Create ───────────────────────────────────────────────────────────────────

export function CreateGroupModal({ onClose, onCreated }: { onClose: () => void; onCreated?: (g: Group) => void }) {
    const friends = useFriendsStore(s => s.friends);
    const createGroup = useGroupsStore(s => s.createGroup);
    const [name, setName] = useState('');
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const nameRef = useAutoFocus<HTMLInputElement>();

    const toggle = (id: string) => setSelected(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim() || busy) return;
        setBusy(true);
        const res = await createGroup(name.trim(), [...selected]);
        setBusy(false);
        if (!res.ok) {
            toast.error(res.error || 'Could not create the group');
            return;
        }
        toast.success(`Group "${name.trim()}" created`);
        if (res.group) onCreated?.(res.group);
        onClose();
    };

    return (
        <Modal title="New group" onClose={onClose}>
            <form onSubmit={submit} className="flex flex-col gap-4">
                <p className="text-sm text-text-muted">
                    A group keeps its room and its members. Only members can join, and calls stay end-to-end encrypted.
                </p>
                <div>
                    <label htmlFor="group-name" className="block text-sm font-medium text-text-main mb-1.5">Name</label>
                    <input id="group-name" ref={nameRef} className={inputClass} value={name} maxLength={GROUP_NAME_MAX}
                        placeholder="e.g. Friday Gaming" onChange={e => setName(e.currentTarget.value)} />
                </div>
                <div>
                    <p className="text-sm font-medium text-text-main mb-1.5">Members</p>
                    {friends.length === 0 ? (
                        <p className="text-sm text-text-muted">Add friends first, then you can put them in a group.</p>
                    ) : (
                        <ul className="flex flex-col gap-1 max-h-60 overflow-y-auto -mx-1 px-1">
                            {friends.map(f => (
                                <li key={f.id}>
                                    <label className="flex items-center gap-3 px-2 py-1.5 rounded-xl hover:bg-tint cursor-pointer">
                                        <input type="checkbox" className="accent-[var(--color-primary)] w-4 h-4" checked={selected.has(f.id)} onChange={() => toggle(f.id)} />
                                        <Avatar name={f.name} color={f.avatarColor} size={28} />
                                        <span className="text-sm text-text-main truncate">{f.name}</span>
                                    </label>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                <button type="submit" className={primaryBtn} disabled={!name.trim() || busy}>
                    {busy ? 'Creating…' : selected.size > 0 ? `Create group with ${selected.size} ${selected.size === 1 ? 'friend' : 'friends'}` : 'Create group'}
                </button>
            </form>
        </Modal>
    );
}

// ── Settings ─────────────────────────────────────────────────────────────────

function RenameInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
    const ref = useAutoFocus<HTMLInputElement>();
    return <input ref={ref} className={inputClass} value={value} maxLength={GROUP_NAME_MAX} aria-label="Group name" onChange={e => onChange(e.currentTarget.value)} />;
}

function RoleBadge({ role }: { role: GroupMember['role'] }) {
    if (role === 'member') return null;
    return (
        <span className={`inline-flex items-center gap-1 h-5 px-1.5 rounded-md text-xs font-semibold ${role === 'owner' ? 'bg-primary/10 text-primary' : 'bg-surface-3 text-text-muted'}`}>
            {role === 'owner' ? <Crown className="w-3 h-3" /> : <ShieldCheck className="w-3 h-3" />}
            {role === 'owner' ? 'Owner' : 'Admin'}
        </span>
    );
}

export function GroupSettingsModal({ groupId, onClose }: { groupId: string; onClose: () => void }) {
    const group = useGroupsStore(s => s.groups.find(g => g.id === groupId));
    const { renameGroup, deleteGroup, addMember, removeMember, setRole, setNotify } = useGroupsStore();
    const friends = useFriendsStore(s => s.friends);
    const me = useAuthStore(s => s.user);
    const [name, setName] = useState(group?.name ?? '');
    const [editingName, setEditingName] = useState(false);
    const [confirm, setConfirm] = useState<null | 'leave' | 'delete'>(null);
    const [busy, setBusy] = useState(false);

    const addable = useMemo(
        () => friends.filter(f => !group?.members.some(m => m.id === f.id)),
        [friends, group],
    );

    // The group may disappear (deleted elsewhere, or we left it).
    useEffect(() => {
        if (!group) onClose();
    }, [group, onClose]);
    if (!group || !me) return null;

    const isOwner = group.myRole === 'owner';
    const canManage = isOwner || group.myRole === 'admin';

    const run = async (fn: () => Promise<string | null>, success?: string) => {
        setBusy(true);
        const err = await fn();
        setBusy(false);
        if (err) toast.error(err);
        else if (success) toast.success(success);
        return !err;
    };

    const canRemove = (m: GroupMember) =>
        m.id !== me.id && (isOwner || (group.myRole === 'admin' && m.role === 'member'));

    return (
        <Modal title={group.name} onClose={onClose}>
            <div className="flex flex-col gap-5">
                {/* Name */}
                {canManage && (
                    editingName ? (
                        <form
                            className="flex gap-2"
                            onSubmit={async e => {
                                e.preventDefault();
                                if (await run(() => renameGroup(group.id, name.trim()))) setEditingName(false);
                            }}
                        >
                            <RenameInput value={name} onChange={setName} />
                            <button type="submit" className={primaryBtn} disabled={!name.trim() || busy} aria-label="Save name"><Check className="w-4 h-4" /></button>
                        </form>
                    ) : (
                        <button onClick={() => { setName(group.name); setEditingName(true); }} className="self-start inline-flex items-center gap-1.5 text-sm text-text-muted hover:text-text-main">
                            <Pencil className="w-3.5 h-3.5" /> Rename group
                        </button>
                    )
                )}

                {/* Notifications */}
                <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-surface-2 border border-line-subtle cursor-pointer">
                    <span className="flex items-center gap-3">
                        {group.notify ? <Bell className="w-4 h-4 text-primary" /> : <BellOff className="w-4 h-4 text-text-muted" />}
                        <span className="flex flex-col">
                            <span className="text-sm font-medium text-text-main">Notify me</span>
                            <span className="text-xs text-text-muted">Push notification when someone enters the group room</span>
                        </span>
                    </span>
                    <input type="checkbox" className="accent-[var(--color-primary)] w-4 h-4" checked={group.notify}
                        onChange={e => run(() => setNotify(group.id, e.currentTarget.checked))} />
                </label>

                {/* Members */}
                <div>
                    <p className="text-sm font-medium text-text-main mb-2">Members · {group.members.length}</p>
                    <ul className="flex flex-col gap-1">
                        {group.members.map(m => (
                            <li key={m.id} className="flex items-center gap-3 px-2 py-1.5 rounded-xl hover:bg-tint">
                                <Avatar name={m.name} color={m.avatarColor} size={30} />
                                <span className="flex-1 min-w-0 flex items-center gap-2">
                                    <span className="text-sm text-text-main truncate">{m.name}{m.id === me.id ? ' (you)' : ''}</span>
                                    <RoleBadge role={m.role} />
                                </span>
                                {isOwner && m.role !== 'owner' && (
                                    <button
                                        disabled={busy}
                                        onClick={() => run(() => setRole(group.id, m.id, m.role === 'admin' ? 'member' : 'admin'),
                                            m.role === 'admin' ? `${m.name} is now a member` : `${m.name} is now an admin`)}
                                        className="h-8 px-2.5 rounded-lg text-xs font-semibold border border-line text-text-main hover:bg-surface-2"
                                    >
                                        {m.role === 'admin' ? 'Make member' : 'Make admin'}
                                    </button>
                                )}
                                {canRemove(m) && (
                                    <button
                                        disabled={busy}
                                        aria-label={`Remove ${m.name}`}
                                        title={`Remove ${m.name}`}
                                        onClick={() => run(() => removeMember(group.id, m.id), `${m.name} was removed`)}
                                        className="h-8 w-8 rounded-lg flex items-center justify-center text-danger hover:bg-danger-soft"
                                    >
                                        <X className="w-4 h-4" />
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                </div>

                {/* Add friends */}
                {canManage && addable.length > 0 && (
                    <div>
                        <p className="text-sm font-medium text-text-main mb-2">Add friends</p>
                        <ul className="flex flex-col gap-1 max-h-48 overflow-y-auto">
                            {addable.map(f => (
                                <li key={f.id} className="flex items-center gap-3 px-2 py-1.5 rounded-xl hover:bg-tint">
                                    <Avatar name={f.name} color={f.avatarColor} size={30} />
                                    <span className="flex-1 text-sm text-text-main truncate">{f.name}</span>
                                    <button
                                        disabled={busy}
                                        onClick={() => run(() => addMember(group.id, f.id), `${f.name} added`)}
                                        className="h-8 px-2.5 rounded-lg text-xs font-semibold text-primary border border-primary/30 hover:bg-primary/10 inline-flex items-center gap-1"
                                    >
                                        <Plus className="w-3.5 h-3.5" /> Add
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                {/* Leave / delete */}
                <div className="flex flex-col gap-2 pt-2 border-t border-line-subtle">
                    {confirm ? (
                        <div className="p-3 rounded-xl bg-danger-soft border border-danger-line flex flex-col gap-3">
                            <p className="text-sm text-text-main">
                                {confirm === 'delete'
                                    ? 'Delete this group for everyone? Members are taken out of the room right away. This cannot be undone.'
                                    : isOwner
                                        ? 'Leave this group? Ownership passes to an admin (or the longest member). If you are the last one, the group is deleted.'
                                        : 'Leave this group? You can only come back if an admin adds you again.'}
                            </p>
                            <div className="flex gap-2">
                                <button onClick={() => setConfirm(null)} className="flex-1 h-10 rounded-xl border border-line text-sm font-medium hover:bg-surface-2">Cancel</button>
                                <button
                                    disabled={busy}
                                    onClick={async () => {
                                        const ok = confirm === 'delete'
                                            ? await run(() => deleteGroup(group.id), 'Group deleted')
                                            : await run(() => removeMember(group.id, me.id), 'You left the group');
                                        if (ok) onClose();
                                    }}
                                    className="flex-1 h-10 rounded-xl bg-danger-strong text-white text-sm font-bold hover:bg-danger-strong-hover"
                                >
                                    {confirm === 'delete' ? 'Delete group' : 'Leave group'}
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex gap-2">
                            <button onClick={() => setConfirm('leave')} className="flex-1 h-10 rounded-xl border border-line text-sm font-medium text-text-main hover:bg-surface-2 inline-flex items-center justify-center gap-2">
                                <LogOut className="w-4 h-4" /> Leave group
                            </button>
                            {isOwner && (
                                <button onClick={() => setConfirm('delete')} className="flex-1 h-10 rounded-xl border border-danger-line text-sm font-medium text-danger hover:bg-danger-soft inline-flex items-center justify-center gap-2">
                                    <Trash2 className="w-4 h-4" /> Delete group
                                </button>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </Modal>
    );
}
