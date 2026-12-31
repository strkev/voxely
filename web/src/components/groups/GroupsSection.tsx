import { badgeCount } from '@/lib/badge';
import React, { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from '@/lib/router';
import { useGroupsStore, arrangeGroups, MAX_PINNED, type Group } from '@/store/useGroupsStore';
import { useUIStore } from '@/store/useUIStore';
import { StorageBadge } from '@/components/chat/ChatStorage';
import { Users, Plus, Settings, BellOff, MessageSquare, Pin, ArrowUp, ArrowDown, GripVertical, ChevronDown, Check } from '@/lib/icons';
import { Avatar, CreateGroupModal, GroupSettingsModal } from './GroupModals';
import { GroupChatPanel } from './GroupChatPanel';
import { Button } from '@/components/ui/Button';
import { toast } from '@/lib/toast';

/** Shown before "Show all": phones / larger screens. */
const LIMIT_MOBILE = 3;
const LIMIT_DESKTOP = 6;

/** Unread messages; more than 9 show as "9+". */
function UnreadBadge({ count }: { count: number }) {
    if (count <= 0) return null;
    return (
        <span className="absolute -top-2 -right-2 min-w-5 h-5 px-1 rounded-full bg-primary text-white text-[11px] leading-none font-bold flex items-center justify-center ring-2 ring-surface tabular-nums">
            {badgeCount(count)}
        </span>
    );
}

/** Avatars shown before "+N" (keeps the row next to the buttons on narrow cards). */
const MAX_AVATARS = 3;

function GroupCard({ group, onSettings, onChat }: { group: Group; onSettings: () => void; onChat: () => void }) {
    const router = useRouter();
    // Who is in the voice room right now (invisible users are never listed).
    const inVoice = group.participants
        .map(id => group.members.find(m => m.id === id))
        .filter((m): m is NonNullable<typeof m> => !!m);
    const active = inVoice.length > 0;

    return (
        <div className={`@container h-full bg-surface border rounded-2xl p-5 flex flex-col gap-4 shadow-flat transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md ${active ? 'border-primary/40' : 'border-line-subtle'}`}>
            <div className="flex items-start justify-between gap-3">
                <h3 className="min-w-0 font-semibold text-text-main text-lg flex items-center gap-2">
                    {group.pinned && <Pin className="w-3.5 h-3.5 text-primary shrink-0" aria-label="Pinned" />}
                    <span className="truncate">{group.name}</span>
                    {!group.notify && <BellOff className="w-3.5 h-3.5 text-text-faint shrink-0" aria-label="Notifications off" />}
                </h3>
                <button
                    onClick={onSettings}
                    aria-label={`Settings for ${group.name}`}
                    title="Group settings"
                    className="shrink-0 p-2 -m-1 rounded-lg text-text-muted hover:text-text-main hover:bg-tint"
                >
                    <span className="relative block"><Settings className="w-4 h-4" /><StorageBadge chat={group} /></span>
                </button>
            </div>
            <div className="flex items-center justify-between gap-3 mt-auto">
                <div className="flex -space-x-2 overflow-hidden min-w-0" aria-label={active ? `In voice: ${inVoice.map(m => m.name).join(', ')}` : undefined}>
                    {inVoice.slice(0, inVoice.length > MAX_AVATARS ? MAX_AVATARS - 1 : MAX_AVATARS).map(m => <Avatar key={m.id} name={m.name} color={m.avatarColor} />)}
                    {inVoice.length > MAX_AVATARS && (
                        <span className="shrink-0 inline-flex h-8 min-w-8 px-1 rounded-full bg-surface-3 items-center justify-center text-xs font-bold text-text-muted ring-2 ring-surface">
                            +{inVoice.length - (MAX_AVATARS - 1)}
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                    <button
                        onClick={onChat}
                        aria-label={group.unread > 0 ? `Chat, ${group.unread >= 100 ? '99+' : group.unread} unread` : 'Chat'}
                        title="Chat"
                        className="relative h-9 px-2.5 @[15rem]:px-3 rounded-xl text-sm font-semibold border border-line text-text-main hover:bg-surface-2 transition-colors flex items-center gap-1.5"
                    >
                        <MessageSquare className="w-4 h-4" />
                        {/* Icon only on narrow cards, so the avatars keep their room. */}
                        <span className="hidden @[15rem]:inline">Chat</span>
                        <UnreadBadge count={group.unread} />
                    </button>
                    <button
                        onClick={() => router.push(`/room/${group.id}`)}
                        className={`h-9 px-4 rounded-xl text-sm font-semibold transition-colors ${active ? 'bg-primary text-white hover:bg-primary-hover' : 'border border-line text-text-main hover:bg-surface-2'}`}
                    >
                        Join
                    </button>
                </div>
            </div>
        </div>
    );
}

/** A card in "Arrange" mode: pin, move, drag (on desktop). */
function ArrangeCard({
    group, canPin, canUp, canDown, onPin, onUp, onDown, dragProps,
}: {
    group: Group;
    canPin: boolean;
    canUp: boolean;
    canDown: boolean;
    onPin: () => void;
    onUp: () => void;
    onDown: () => void;
    dragProps: React.HTMLAttributes<HTMLDivElement> & { draggable: boolean };
}) {
    const base = 'p-1.5 rounded-lg hover:bg-tint disabled:opacity-30 disabled:pointer-events-none';
    const iconBtn = `${base} text-text-muted hover:text-text-main`;
    return (
        <div {...dragProps} className="h-full bg-surface border border-dashed border-line rounded-2xl pl-3 pr-1.5 py-2 flex items-center gap-1 cursor-grab active:cursor-grabbing">
            <GripVertical className="w-4 h-4 text-text-faint shrink-0 hidden md:block" aria-hidden="true" />
            <span className="flex-1 min-w-0 truncate font-semibold text-text-main ml-1" title={group.name}>{group.name}</span>
            <button
                onClick={onPin}
                disabled={!group.pinned && !canPin}
                aria-pressed={group.pinned}
                aria-label={group.pinned ? `Unpin ${group.name}` : `Pin ${group.name}`}
                title={group.pinned ? 'Unpin' : canPin ? 'Pin to the top' : `You can pin up to ${MAX_PINNED} groups`}
                className={group.pinned ? `${base} text-primary` : iconBtn}
            >
                <Pin className="w-4 h-4" />
            </button>
            <button onClick={onUp} disabled={!canUp} aria-label={`Move ${group.name} up`} className={iconBtn}>
                <ArrowUp className="w-4 h-4" />
            </button>
            <button onClick={onDown} disabled={!canDown} aria-label={`Move ${group.name} down`} className={iconBtn}>
                <ArrowDown className="w-4 h-4" />
            </button>
        </div>
    );
}

/** "Your Groups" on the dashboard: fixed, named rooms with their chat and live status. */
export function GroupsSection() {
    const groups = useGroupsStore(s => s.groups);
    const loaded = useGroupsStore(s => s.loaded);
    const saveLayout = useGroupsStore(s => s.saveLayout);
    const setGroupChatId = useUIStore(s => s.setGroupChatId);
    const directs = useGroupsStore(s => s.directs);
    const params = useSearchParams();
    const router = useRouter();
    const [creating, setCreating] = useState(false);
    const [settingsFor, setSettingsFor] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [arranging, setArranging] = useState(false);
    const [dragId, setDragId] = useState<string | null>(null);

    const sorted = useMemo(() => arrangeGroups(groups), [groups]);
    const pinnedCount = sorted.filter(g => g.pinned).length;

    // Opened from a push ("/dashboard?chat=<id>"): show that chat once the groups are known.
    const chatParam = params.get('chat');
    useEffect(() => {
        if (!chatParam || !loaded) return;
        router.replace('/dashboard');
        if (groups.some(g => g.id === chatParam)) setGroupChatId(chatParam);
        else if (directs.some(d => d.id === chatParam)) useUIStore.getState().setDirectChatId(chatParam);
    }, [chatParam, loaded, groups, directs, setGroupChatId, router]);
    // Leaving the dashboard closes the chat.
    useEffect(() => () => setGroupChatId(null), [setGroupChatId]);

    const save = async (list: Group[], pinned: string[]) => {
        const err = await saveLayout(list.map(g => g.id), pinned);
        if (err) toast.error(err);
    };
    const pinnedIds = () => sorted.filter(g => g.pinned).map(g => g.id);

    /** Moves a group within its section (pinned or not) to index `to` of the whole list. */
    const moveTo = (id: string, to: number) => {
        const from = sorted.findIndex(g => g.id === id);
        const target = sorted[to];
        if (from < 0 || !target || target.pinned !== sorted[from].pinned) return;
        const list = [...sorted];
        const [g] = list.splice(from, 1);
        list.splice(to, 0, g);
        void save(list, pinnedIds());
    };

    const togglePin = (g: Group) => {
        const pinned = pinnedIds();
        if (g.pinned) {
            // Unpinned: first of the others.
            const list = sorted.filter(x => x.id !== g.id);
            list.splice(pinned.length - 1, 0, g);
            void save(list, pinned.filter(id => id !== g.id));
        } else {
            if (pinned.length >= MAX_PINNED) return;
            // Pinned: last of the pinned ones.
            const list = sorted.filter(x => x.id !== g.id);
            list.splice(pinned.length, 0, g);
            void save(list, [...pinned, g.id]);
        }
    };

    const n = sorted.length;
    // Cards past the limit: hidden on phones from 3, everywhere from 6.
    const cardClass = (i: number) => {
        if (expanded || arranging) return '';
        if (i >= LIMIT_DESKTOP) return 'hidden';
        if (i >= LIMIT_MOBILE) return 'hidden md:block';
        return '';
    };
    // The toggle: always when there are more than 6, only on phones for 4–6.
    const toggleClass = n > LIMIT_DESKTOP ? '' : n > LIMIT_MOBILE ? 'md:hidden' : 'hidden';

    return (
        <section className="mb-8 sm:mb-12 animate-slide-up" aria-labelledby="groups-heading" data-tutorial="groups-section">
            <div className="flex items-center justify-between mb-4 gap-3">
                <h2 id="groups-heading" className="text-xl font-medium text-text-main flex items-center gap-2 whitespace-nowrap min-w-0">
                    <Users className="w-5 h-5 text-primary" />
                    Your Groups
                </h2>
                <div className="flex items-center gap-2 shrink-0">
                    {n > 1 && (
                        <Button
                            variant={arranging ? 'primary' : 'outline'}
                            size="compact"
                            className={arranging ? 'text-sm' : 'text-sm text-text-muted border-line hover:bg-surface-2'}
                            onClick={() => setArranging(a => !a)}
                        >
                            {arranging ? <><Check className="w-4 h-4" /> Done</> : 'Arrange'}
                        </Button>
                    )}
                    {!arranging && (
                        <Button variant="outline" size="compact" className="text-sm text-primary border-primary/30 hover:bg-primary/10" onClick={() => setCreating(true)}>
                            <Plus className="w-4 h-4" /> New<span className="hidden sm:inline"> group</span>
                        </Button>
                    )}
                </div>
            </div>

            {arranging && (
                <p className="text-sm text-text-muted mb-3">
                    Pin up to {MAX_PINNED} groups to keep them at the top ({pinnedCount}/{MAX_PINNED} pinned). Move groups with the arrows<span className="hidden md:inline"> or drag them</span>.
                </p>
            )}

            {loaded && n === 0 ? (
                <div className="bg-surface border border-line-subtle rounded-2xl px-5 py-4 flex items-center gap-3 text-sm text-text-muted">
                    <Users className="w-5 h-5 shrink-0 text-text-faint" />
                    <p>Groups keep a call and a chat for the same people, like your weekly gaming night. Only members can join.</p>
                </div>
            ) : (
                <>
                    <div className={`grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 ${arranging ? 'gap-2 md:gap-3' : 'gap-4'}`}>
                        {sorted.map((g, i) => (
                            <div key={g.id} className={cardClass(i)}>
                                {arranging ? (
                                    <ArrangeCard
                                        group={g}
                                        canPin={pinnedCount < MAX_PINNED}
                                        canUp={i > 0 && sorted[i - 1].pinned === g.pinned}
                                        canDown={i < n - 1 && sorted[i + 1].pinned === g.pinned}
                                        onPin={() => togglePin(g)}
                                        onUp={() => moveTo(g.id, i - 1)}
                                        onDown={() => moveTo(g.id, i + 1)}
                                        dragProps={{
                                            draggable: true,
                                            onDragStart: e => {
                                                setDragId(g.id);
                                                if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                                            },
                                            onDragEnd: () => setDragId(null),
                                            onDragOver: e => {
                                                const from = sorted.find(x => x.id === dragId);
                                                if (from && from.pinned === g.pinned) e.preventDefault();
                                            },
                                            onDrop: e => {
                                                e.preventDefault();
                                                if (dragId && dragId !== g.id) moveTo(dragId, i);
                                                setDragId(null);
                                            },
                                            style: { opacity: dragId === g.id ? 0.4 : 1 },
                                        }}
                                    />
                                ) : (
                                    <GroupCard
                                        group={g}
                                        onSettings={() => setSettingsFor(g.id)}
                                        onChat={() => setGroupChatId(g.id)}
                                    />
                                )}
                            </div>
                        ))}
                    </div>
                    {!arranging && (
                        <div className={`mt-3 flex justify-center ${toggleClass}`}>
                            <button
                                onClick={() => setExpanded(e => !e)}
                                aria-expanded={expanded}
                                className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium text-text-muted hover:text-text-main hover:bg-tint transition-colors"
                            >
                                {expanded ? 'Show less' : `Show all ${n} groups`}
                                <ChevronDown className={`w-4 h-4 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                            </button>
                        </div>
                    )}
                </>
            )}

            <GroupChatPanel />
            {creating && <CreateGroupModal onClose={() => setCreating(false)} />}
            {settingsFor && <GroupSettingsModal groupId={settingsFor} onClose={() => setSettingsFor(null)} />}
        </section>
    );
}
