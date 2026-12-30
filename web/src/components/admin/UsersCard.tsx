import { useMemo, useState } from 'react';
import { getContrastColor } from '@/lib/colors';
import { Loader2, RotateCcw, Search } from '@/lib/icons';
import type { AdminUser } from './types';
import { ago, date } from './format';
import { Card } from './ui';
import { UserActions } from './UserActions';

/** Searchable list of all accounts with the per-user "Manage" menu. */
export function UsersCard({ users, me, onReload, onDelete, onReset }: {
    users: AdminUser[] | null; me: string; onReload: () => void; onDelete: (u: AdminUser) => void; onReset: (u: AdminUser) => void;
}) {
    const [query, setQuery] = useState('');
    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        return (users ?? []).filter(u => !q || u.name.toLowerCase().includes(q) || (u.invitedBy ?? '').toLowerCase().includes(q));
    }, [users, query]);

    return (
                            <Card title={`Users${users ? ` (${users.length})` : ''}`} right={
            <div className="flex items-center gap-2">
                <div className="relative">
                    <Search className="w-4 h-4 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input value={query} onInput={e => setQuery((e.target as HTMLInputElement).value)} placeholder="Search"
                        className="pl-8 pr-3 py-1.5 text-sm rounded-xl border border-line bg-surface text-text-main w-40 sm:w-56 focus:outline-none focus:border-primary" />
                </div>
                <button onClick={onReload} title="Reload" className="p-1.5 rounded-lg text-text-muted hover:bg-surface-3"><RotateCcw className="w-4 h-4" /></button>
            </div>
        }>
            {!users ? (
                <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-primary" /></div>
            ) : (
                <div className="overflow-x-auto -mx-5 -my-5">
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="text-left text-xs font-bold text-text-muted uppercase tracking-widest border-b border-line-subtle">
                                <th className="px-5 py-3">Name</th>
                                <th className="px-3 py-3">Registered</th>
                                <th className="px-3 py-3">Last active</th>
                                <th className="px-3 py-3">Invited by</th>
                                <th className="px-3 py-3">Rights</th>
                                <th className="px-5 py-3 text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-line-subtle">
                            {filtered.map(u => (
                                <tr key={u.id} className="text-text-main">
                                    <td className="px-5 py-2.5">
                                        <div className="flex items-center gap-2.5 min-w-0">
                                            <span className="relative shrink-0">
                                                <span className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold"
                                                    style={{ background: u.avatarColor, color: getContrastColor(u.avatarColor) }}>
                                                    {u.name.slice(0, 2).toUpperCase()}
                                                </span>
                                                {u.online && <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-status-online border-2 border-surface" />}
                                            </span>
                                            <span className="font-medium truncate" title={u.id}>{u.name}</span>
                                        </div>
                                    </td>
                                    <td className="px-3 py-2.5 text-text-muted whitespace-nowrap">{date(u.createdAt)}</td>
                                    <td className="px-3 py-2.5 text-text-muted whitespace-nowrap">{u.online ? <span className="text-success">online</span> : ago(u.lastActiveAt)}</td>
                                    <td className="px-3 py-2.5 text-text-muted">{u.invitedBy ?? '–'}</td>
                                    <td className="px-3 py-2.5 whitespace-nowrap">
                                        {u.isAdmin && <span className="inline-block px-2 py-0.5 rounded-md text-xs font-semibold bg-primary/10 text-primary mr-1">admin</span>}
                                        {u.canInvite && <span className="inline-block px-2 py-0.5 rounded-md text-xs font-semibold bg-surface-3 text-text-muted">invites</span>}
                                    </td>
                                    <td className="px-5 py-2.5 text-right">
                                        {u.id === me || u.isAdmin ? (
                                            <span className="text-xs text-text-muted" title={u.id === me ? 'Use the account settings for your own account' : 'Admins can only be changed on the server (voxely-admin)'}>–</span>
                                        ) : (
                                            <UserActions user={u} onChanged={onReload} onDelete={() => onDelete(u)} onReset={() => onReset(u)} />
                                        )}
                                    </td>
                                </tr>
                            ))}
                            {filtered.length === 0 && (
                                <tr><td colSpan={6} className="px-5 py-6 text-center text-text-muted">No users found.</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}
        </Card>
    );
}
