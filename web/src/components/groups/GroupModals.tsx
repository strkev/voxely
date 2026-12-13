import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal as SharedModal, ModalBody } from '@/components/ui/Modal';
import { useGroupsStore, type Group, type GroupMember } from '@/store/useGroupsStore';
import { useFriendsStore } from '@/store/useFriendsStore';
import { useAuthStore } from '@/store/useAuthStore';
import { DEFAULT_AVATAR_COLOR, getContrastColor } from '@/lib/colors';
import { toast } from '@/lib/toast';
import { getPushState } from '@/lib/push';
import { X, Crown, ShieldCheck, ShieldOff, Bell, BellOff, Trash2, LogOut, Plus, Check, Pencil, UserMinus, UserPlus } from '@/lib/icons';
import { Button, buttonClasses } from '@/components/ui/Button';

// ── Shared bits ──────────────────────────────────────────────────────────────

/** Same limit as the server (validate.MaxGroupNameLen): keeps the room's top bar short. */
export const GROUP_NAME_MAX = 32;

export function initials(name: string) {
    return name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
}

export function Avatar({ name, color, size = 32 }: { name: string; color?: string; size?: number }) {
    const bg = color || DEFAULT_AVATAR_COLOR;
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
    return (
        <SharedModal title={title} onClose={onClose}>
            <ModalBody>{children}</ModalBody>
        </SharedModal>
    );
}

const inputClass = 'w-full h-11 px-4 rounded-xl border border-line bg-surface text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary/50';
/** Focuses an input once it is mounted (autoFocus does not fire inside portals). */
function useAutoFocus<T extends HTMLElement>() {
    const ref = useRef<T>(null);
    useEffect(() => { ref.current?.focus(); }, []);
    return ref;
}

const primaryBtn = buttonClasses('primary', 'md');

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

/** "Manage" menu of one member: admin rights and removing from the group. */
function MemberMenu({ name, busy, isAdmin, onToggleAdmin, onRemove }: {
    name: string;
    busy: boolean;
    isAdmin: boolean;
    onToggleAdmin?: () => void;
    onRemove?: () => void;
}) {
    const [open, setOpen] = useState(false);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const [pos, setPos] = useState<{ top?: number; bottom?: number; right: number }>({ right: 0 });
    const ref = useRef<HTMLDivElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const btn = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!open) return;
        const dismiss = () => { setOpen(false); setConfirmRemove(false); };
        const onDown = (e: MouseEvent) => {
            const t = e.target as Node;
            if (!ref.current?.contains(t) && !menuRef.current?.contains(t)) dismiss();
        };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); dismiss(); } };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('scroll', dismiss, true);
        window.addEventListener('resize', dismiss);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey, true);
            window.removeEventListener('scroll', dismiss, true);
            window.removeEventListener('resize', dismiss);
        };
    }, [open]);

    // The panel scrolls (would clip an absolute menu) and the dashboard's
    // dialog is transformed (would offset a fixed one) – so the menu is
    // rendered into <body>, fixed next to the button, above dialogs.
    const toggle = () => {
        const r = btn.current?.getBoundingClientRect();
        if (r) {
            const right = window.innerWidth - r.right;
            setPos(window.innerHeight - r.bottom < 160 ? { bottom: window.innerHeight - r.top + 4, right } : { top: r.bottom + 4, right });
        }
        setConfirmRemove(false);
        setOpen(!open);
    };
    const pick = (fn?: () => void) => { setOpen(false); setConfirmRemove(false); fn?.(); };

    const item = 'w-full text-left px-4 py-2.5 text-sm flex items-center gap-2.5 hover:bg-surface-2 transition-colors';
    return (
        <div ref={ref} className="relative shrink-0">
            <button ref={btn} onClick={toggle} disabled={busy} aria-haspopup="menu" aria-expanded={open} aria-label={`Manage ${name}`}
                className="h-8 px-3 rounded-lg text-xs font-semibold border border-line text-text-main bg-surface hover:bg-surface-3 transition-colors disabled:opacity-50">
                Manage
            </button>
            {open && createPortal(
                <div ref={menuRef} role="menu" data-popover-open className="fixed w-56 z-(--z-modal-nested) bg-surface border border-line-subtle rounded-xl shadow-xl overflow-hidden py-1" style={pos}>
                    {onToggleAdmin && (
                        <button role="menuitem" className={`${item} text-text-main`} onClick={() => pick(onToggleAdmin)}>
                            {isAdmin
                                ? <><ShieldOff className="w-4 h-4 text-text-muted" /> Remove admin rights</>
                                : <><ShieldCheck className="w-4 h-4 text-text-muted" /> Make admin</>}
                        </button>
                    )}
                    {onToggleAdmin && onRemove && <div className="my-1 h-px bg-surface-3" />}
                    {onRemove && (confirmRemove ? (
                        <button role="menuitem" className={`${item} text-danger`} onClick={() => pick(onRemove)}>
                            <UserMinus className="w-4 h-4" /> Click again to remove
                        </button>
                    ) : (
                        <button role="menuitem" className={`${item} text-danger`} onClick={() => setConfirmRemove(true)}>
                            <UserMinus className="w-4 h-4" /> Remove from group
                        </button>
                    ))}
                </div>,
                document.body,
            )}
        </div>
    );
}

export function GroupSettingsModal({ groupId, onClose }: { groupId: string; onClose: () => void }) {
    const name = useGroupsStore(s => s.groups.find(g => g.id === groupId)?.name);
    return (
        <Modal title={name ?? 'Group'} onClose={onClose}>
            <GroupSettings groupId={groupId} onClose={onClose} />
        </Modal>
    );
}

/** Push notifications are on for this device (Settings → Notifications). */
function usePushEnabled(): boolean {
    const [on, setOn] = useState(false);
    useEffect(() => {
        let alive = true;
        void getPushState().then(st => { if (alive) setOn(st === 'on'); });
        return () => { alive = false; };
    }, []);
    return on;
}

/** Rename, notifications, members, leave/delete: in the dashboard's modal and the room's side panel. */
export function GroupSettings({ groupId, onClose }: { groupId: string; onClose: () => void }) {
    const group = useGroupsStore(s => s.groups.find(g => g.id === groupId));
    const { renameGroup, deleteGroup, addMember, removeMember, setRole, setNotify } = useGroupsStore();
    const friends = useFriendsStore(s => s.friends);
    const me = useAuthStore(s => s.user);
    const [name, setName] = useState(group?.name ?? '');
    const [editingName, setEditingName] = useState(false);
    const [confirm, setConfirm] = useState<null | 'leave' | 'delete'>(null);
    const [busy, setBusy] = useState(false);
    const pushOn = usePushEnabled();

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

    const heading = 'text-xs font-bold uppercase tracking-wider text-text-muted mb-2 px-1';
    const iconBtn = 'w-8 h-8 shrink-0 rounded-lg flex items-center justify-center text-text-muted transition-colors hover:bg-tint hover:text-text-main disabled:opacity-40';
    const rowBtn = 'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium cursor-pointer';

    return (
        <div className="flex flex-col gap-6">
            {/* Name */}
            {canManage && (
                <section>
                    <h3 className={heading}>Name</h3>
                    {editingName ? (
                        <form
                            className="flex gap-2"
                            onSubmit={async e => {
                                e.preventDefault();
                                if (await run(() => renameGroup(group.id, name.trim()))) setEditingName(false);
                            }}
                        >
                            <RenameInput value={name} onChange={setName} />
                            <button type="submit" className={primaryBtn} disabled={!name.trim() || busy} aria-label="Save name"><Check className="w-4 h-4" /></button>
                            <button type="button" className={iconBtn + ' h-auto self-stretch'} onClick={() => setEditingName(false)} aria-label="Cancel"><X className="w-4 h-4" /></button>
                        </form>
                    ) : (
                        <div className="flex items-center gap-2 pl-3 pr-1 py-1 rounded-xl bg-surface-2 border border-line-subtle">
                            <span className="flex-1 min-w-0 text-sm font-medium text-text-main truncate">{group.name}</span>
                            <button onClick={() => { setName(group.name); setEditingName(true); }} className={iconBtn} title="Rename group" aria-label="Rename group">
                                <Pencil className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    )}
                </section>
            )}

            {/* Notifications: only once push is on for this device (Settings → Notifications) */}
            {pushOn && <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-surface-2 border border-line-subtle cursor-pointer">
                <span className="flex items-center gap-3 min-w-0">
                    {group.notify ? <Bell className="w-4 h-4 shrink-0 text-primary" /> : <BellOff className="w-4 h-4 shrink-0 text-text-muted" />}
                    <span className="flex flex-col min-w-0">
                        <span className="text-sm font-medium text-text-main">Notify me</span>
                        <span className="text-xs text-text-muted">When someone writes or enters the voice room</span>
                    </span>
                </span>
                <input type="checkbox" className="accent-[var(--color-primary)] w-4 h-4 shrink-0" checked={group.notify}
                    onChange={e => run(() => setNotify(group.id, e.currentTarget.checked))} />
            </label>}

            {/* Members */}
            <section>
                <h3 className={heading}>Members · {group.members.length}</h3>
                <ul className="flex flex-col gap-2">
                    {group.members.map(m => {
                        const canToggleAdmin = isOwner && m.role !== 'owner';
                        return (
                            <li key={m.id} className="flex items-center gap-3 px-3 py-2.5 rounded-xl bg-surface-2 border border-line-subtle">
                                <Avatar name={m.name} color={m.avatarColor} size={32} />
                                {/* Name and role tag side by side; the tag goes below on phones
                                    and whenever the name needs the room (long names). */}
                                <span className="flex-1 min-w-0 flex flex-col items-start gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2">
                                    <span className="max-w-full text-sm font-medium text-text-main truncate" title={m.name}>{m.name}{m.id === me.id ? ' (you)' : ''}</span>
                                    <span className="shrink-0 empty:hidden"><RoleBadge role={m.role} /></span>
                                </span>
                                {(canToggleAdmin || canRemove(m)) && (
                                    <MemberMenu
                                        name={m.name}
                                        busy={busy}
                                        isAdmin={m.role === 'admin'}
                                        onToggleAdmin={canToggleAdmin ? () => run(() => setRole(group.id, m.id, m.role === 'admin' ? 'member' : 'admin'),
                                            m.role === 'admin' ? `${m.name} is now a member` : `${m.name} is now an admin`) : undefined}
                                        onRemove={canRemove(m) ? () => run(() => removeMember(group.id, m.id), `${m.name} was removed`) : undefined}
                                    />
                                )}
                            </li>
                        );
                    })}
                </ul>
            </section>

            {/* Add friends */}
            {canManage && addable.length > 0 && (
                <section>
                    <h3 className={heading}>Add friends</h3>
                    <ul className="flex flex-col gap-2 max-h-56 overflow-y-auto">
                        {addable.map(f => (
                            <li key={f.id} className="flex items-center gap-3 px-3 py-2 rounded-xl bg-surface-2 border border-line-subtle">
                                <Avatar name={f.name} color={f.avatarColor} size={32} />
                                <span className="flex-1 min-w-0 text-sm font-medium text-text-main truncate">{f.name}</span>
                                <button
                                    disabled={busy}
                                    onClick={() => run(() => addMember(group.id, f.id), `${f.name} added`)}
                                    className={`${iconBtn} hover:!bg-primary/10 hover:!text-primary`}
                                    title={`Add ${f.name}`}
                                    aria-label={`Add ${f.name}`}
                                >
                                    <UserPlus className="w-4 h-4" />
                                </button>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {/* Leave / delete */}
            <section className="pt-4 border-t border-line-subtle">
                {confirm ? (
                    <div className="p-3 rounded-xl bg-danger-soft border border-danger-line flex flex-col gap-3">
                        <p className="text-sm text-text-main">
                            {confirm === 'delete'
                                ? 'Delete this group for everyone? Members are taken out of the room right away. This cannot be undone.'
                                : isOwner
                                    ? 'Leave this group? Ownership passes to an admin (or the longest member). If you are the last one, the group is deleted.'
                                    : 'Leave this group? You can only come back if an admin adds you again.'}
                        </p>
                        <div className="flex flex-wrap gap-2">
                            <Button variant="secondary" size="md" className="flex-1 min-w-[7rem]" onClick={() => setConfirm(null)}>Cancel</Button>
                            <Button
                                variant="danger"
                                size="md"
                                className="flex-1 min-w-[7rem]"
                                disabled={busy}
                                onClick={async () => {
                                    const ok = confirm === 'delete'
                                        ? await run(() => deleteGroup(group.id), 'Group deleted')
                                        : await run(() => removeMember(group.id, me.id), 'You left the group');
                                    if (ok) onClose();
                                }}
                            >
                                {confirm === 'delete' ? 'Delete' : 'Leave'}
                            </Button>
                        </div>
                    </div>
                ) : (
                    <div className="flex flex-col gap-0.5">
                        <button onClick={() => setConfirm('leave')} className={`${rowBtn} text-text-main`}>
                            <LogOut className="w-4 h-4 text-text-muted" /> Leave group
                        </button>
                        {isOwner && (
                            <button onClick={() => setConfirm('delete')} className={`${rowBtn} text-danger`}>
                                <Trash2 className="w-4 h-4" /> Delete group
                            </button>
                        )}
                    </div>
                )}
            </section>
        </div>
    );
}
