import React, { useState } from 'react';
import { useRouter } from '@/lib/router';
import { useGroupsStore, type Group } from '@/store/useGroupsStore';
import { useAuthStore } from '@/store/useAuthStore';
import { Users, Plus, Settings, BellOff } from '@/lib/icons';
import { Avatar, CreateGroupModal, GroupSettingsModal } from './GroupModals';

function GroupCard({ group, onSettings }: { group: Group; onSettings: () => void }) {
    const router = useRouter();
    const me = useAuthStore(s => s.user);
    const inside = group.participants
        .map(id => group.members.find(m => m.id === id))
        .filter((m): m is NonNullable<typeof m> => !!m);
    const active = inside.length > 0;
    const others = group.members.filter(m => m.id !== me?.id);

    return (
        <div className={`bg-surface border rounded-2xl p-5 flex flex-col gap-4 shadow-flat transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md ${active ? 'border-primary/40' : 'border-line-subtle'}`}>
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <h3 className="font-semibold text-text-main truncate text-lg flex items-center gap-2">
                        {group.name}
                        {!group.notify && <BellOff className="w-3.5 h-3.5 text-text-faint shrink-0" aria-label="Notifications off" />}
                    </h3>
                    <p className={`text-sm mt-0.5 flex items-center gap-1.5 ${active ? 'text-success' : 'text-text-muted'}`}>
                        {active && <span className="w-2 h-2 rounded-full bg-current animate-pulse" aria-hidden="true" />}
                        {active
                            ? `${inside.map(m => (m.id === me?.id ? 'You' : m.name)).slice(0, 3).join(', ')}${inside.length > 3 ? ` +${inside.length - 3}` : ''} ${inside.length === 1 ? 'is' : 'are'} inside`
                            : `${group.members.length} ${group.members.length === 1 ? 'member' : 'members'}`}
                    </p>
                </div>
                <button
                    onClick={onSettings}
                    aria-label={`Settings for ${group.name}`}
                    title="Group settings"
                    className="shrink-0 p-2 -m-1 rounded-lg text-text-muted hover:text-text-main hover:bg-tint"
                >
                    <Settings className="w-4 h-4" />
                </button>
            </div>
            <div className="flex items-center justify-between gap-3 mt-auto">
                <div className="flex -space-x-2 overflow-hidden">
                    {others.slice(0, 5).map(m => <Avatar key={m.id} name={m.name} color={m.avatarColor} />)}
                    {others.length > 5 && (
                        <span className="shrink-0 inline-flex h-8 w-8 rounded-full bg-surface-3 items-center justify-center text-xs font-bold text-text-muted ring-2 ring-surface">
                            +{others.length - 5}
                        </span>
                    )}
                </div>
                <button
                    onClick={() => router.push(`/room/${group.id}`)}
                    className={`shrink-0 h-9 px-4 rounded-xl text-sm font-semibold transition-colors ${active ? 'bg-primary text-white hover:bg-primary-hover' : 'border border-line text-text-main hover:bg-surface-2'}`}
                >
                    Join
                </button>
            </div>
        </div>
    );
}

/** "Your Groups" on the dashboard: fixed, named rooms with their live status. */
export function GroupsSection() {
    const groups = useGroupsStore(s => s.groups);
    const loaded = useGroupsStore(s => s.loaded);
    const [creating, setCreating] = useState(false);
    const [settingsFor, setSettingsFor] = useState<string | null>(null);

    // Busy groups first, then alphabetical (the server sorts by name).
    const sorted = [...groups].sort((a, b) => Number(b.participants.length > 0) - Number(a.participants.length > 0));

    return (
        <section className="mb-8 sm:mb-12 animate-slide-up" aria-labelledby="groups-heading" data-tutorial="groups-section">
            <div className="flex items-center justify-between mb-4 gap-3">
                <h2 id="groups-heading" className="text-xl font-medium text-text-main flex items-center gap-2">
                    <Users className="w-5 h-5 text-primary" />
                    Your Groups
                </h2>
                <button
                    onClick={() => setCreating(true)}
                    className="h-9 px-3.5 rounded-xl text-sm font-semibold text-primary border border-primary/30 hover:bg-primary/10 inline-flex items-center gap-1.5"
                >
                    <Plus className="w-4 h-4" /> New group
                </button>
            </div>

            {loaded && groups.length === 0 ? (
                <div className="bg-surface border border-dashed border-line rounded-2xl px-5 py-4 flex items-center gap-3 text-sm text-text-muted">
                    <Users className="w-5 h-5 shrink-0 text-text-faint" />
                    <p>Groups keep a room for the same people, like your weekly gaming night. Only members can join.</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {sorted.map(g => <GroupCard key={g.id} group={g} onSettings={() => setSettingsFor(g.id)} />)}
                </div>
            )}

            {creating && <CreateGroupModal onClose={() => setCreating(false)} />}
            {settingsFor && <GroupSettingsModal groupId={settingsFor} onClose={() => setSettingsFor(null)} />}
        </section>
    );
}
