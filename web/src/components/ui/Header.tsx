import { useState, useEffect, useRef } from 'react';
import { Link } from '@/lib/router';
import { useRouter } from '@/lib/router';
import { useAuthStore } from '@/store/useAuthStore';
import { ChevronDown, LogOut, Settings, ShieldCheck, Users } from '@/lib/icons';
import { FriendRequestsModal } from '@/components/FriendRequestsModal';
import { SettingsModal } from '@/components/SettingsModal';
import { useFriendsStore, UserStatus } from '@/store/useFriendsStore';
import { useFriends } from '@/components/FriendsProvider';
import { getContrastColor } from '@/lib/colors';
import Logo from '@/components/ui/Logo';

export function Header() {
    const user = useAuthStore(s => s.user);
    const logout = useAuthStore(s => s.logout);
    const isAdmin = useAuthStore(s => s.isAdmin);
    const guestRoomId = useAuthStore(s => s.guestRoomId);
    const [mounted, setMounted] = useState(false);
    const [open, setOpen] = useState(false);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const router = useRouter();
    const [showFriendsModal, setShowFriendsModal] = useState(false);
    const [showSettings, setShowSettings] = useState(false);
    const { incomingRequests, myStatus } = useFriendsStore();
    const { setStatus } = useFriends();

    useEffect(() => {
        const t = setTimeout(() => setMounted(true), 0);
        return () => clearTimeout(t);
    }, []);

    // Close dropdown on outside click
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);


    // Navigating away from a call no longer ends it: the call is minimised
    // (see CallHost) and keeps running until the user hangs up.

    // Get initials for avatar
    const initials = user?.name
        .split(' ')
        .map(w => w[0])
        .join('')
        .toUpperCase()
        .slice(0, 2) ?? '?';

    return (
        <>
            <header className="w-full h-(--header-height) border-b border-line-subtle bg-[var(--color-surface)] flex items-center justify-between px-3 sm:px-4 z-(--z-header) sticky top-0 shadow-sm">
                <Link href={guestRoomId ? `/room/${guestRoomId}` : user ? '/dashboard' : '/'} className="logo-hover text-xl font-semibold text-text-main flex items-center gap-2">
                    <Logo className="w-10 h-10 shrink-0" />
                    Voxely
                </Link>

                <div className="flex items-center gap-3">
                    {!mounted ? null : user && guestRoomId ? (
                        <div className="flex items-center gap-2 min-w-0">
                            <span className="text-sm font-medium text-text-main max-w-[40vw] truncate">{user.name}</span>
                            <button
                                onClick={() => setShowSettings(true)}
                                aria-label="Settings"
                                title="Settings"
                                className="p-2 rounded-full text-text-muted hover:bg-surface-3 hover:text-text-main transition-colors"
                            >
                                <Settings className="w-5 h-5" />
                            </button>
                        </div>
                    ) : user ? (
                        <div className="relative" ref={dropdownRef}>
                            {/* Avatar trigger button */}
                            <button
                                onClick={() => setOpen(prev => !prev)}
                                className="flex items-center gap-2.5 px-3 py-1.5 rounded-full border border-line bg-surface hover:bg-surface-2 transition-colors shadow-sm group"
                                aria-haspopup="true"
                                aria-expanded={open}
                                data-tutorial="user-dropdown"
                            >
                                <div className="relative">
                                    <div
                                        className="w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold"
                                        style={{
                                            backgroundColor: user?.avatarColor || '#FF5A5F',
                                            color: getContrastColor(user?.avatarColor || '#FF5A5F')
                                        }}
                                    >
                                        {initials}
                                    </div>
                                    <span
                                        className={`friends-sidebar__status-dot ${myStatus === 'online' ? 'friends-sidebar__status-dot--online' : myStatus === 'away' ? 'friends-sidebar__status-dot--away' : myStatus === 'dnd' ? 'friends-sidebar__status-dot--dnd' : 'friends-sidebar__status-dot--invisible'} group-hover:border-line-subtle`}
                                        style={{
                                            position: 'absolute',
                                            bottom: 0,
                                            right: 0,
                                            borderWidth: '2.5px',
                                            width: '12px',
                                            height: '12px'
                                        }}
                                    />
                                </div>
                                <span className="text-sm font-medium text-text-main hidden sm:block max-w-[120px] truncate">
                                    {user.name}
                                </span>
                                <ChevronDown
                                    className={`w-4 h-4 text-text-muted transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
                                />
                            </button>

                            {/* Dropdown menu */}
                            {open && (
                                <div className="absolute right-0 top-full mt-2 w-64 bg-raised border border-line-subtle rounded-2xl shadow-lg overflow-hidden z-50 animate-in fade-in slide-in-from-top-2 duration-150">


                                    {/* Status selector */}
                                    <div className="border-b border-line-subtle px-3 py-2.5">
                                        <div role="radiogroup" aria-label="Status" className="grid grid-cols-[auto_1fr] gap-0.5 bg-surface-3 rounded-lg p-0.5">
                                            {[
                                                { value: 'online' as UserStatus, label: 'Online', color: 'var(--color-status-online)' },
                                                { value: 'away' as UserStatus, label: 'Away', color: 'var(--color-status-away)' },
                                                { value: 'invisible' as UserStatus, label: 'Invisible', color: 'var(--color-status-invisible)' },
                                                { value: 'dnd' as UserStatus, label: 'Do not disturb', color: 'var(--color-status-dnd)', title: 'Nothing rings and no notifications come' },
                                            ].map((option) => (
                                                <button
                                                    key={option.value}
                                                    role="radio"
                                                    aria-checked={myStatus === option.value}
                                                    title={'title' in option ? option.title : undefined}
                                                    onClick={() => setStatus(option.value)}
                                                    className={`flex items-center gap-1.5 min-w-0 px-2 py-1.5 rounded-md text-xs font-medium transition-all duration-150 ${myStatus === option.value
                                                        ? 'bg-surface text-text-main shadow-sm'
                                                        : 'text-text-muted hover:text-text-main hover:bg-black/5'
                                                        }`}
                                                >
                                                    <span
                                                        className="w-2 h-2 rounded-full flex-shrink-0"
                                                        style={{ backgroundColor: option.color }}
                                                    />
                                                    <span className="truncate">{option.label}</span>
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    {/* Menu items */}
                                    <div className="py-1.5">
                                        {isAdmin && (
                                            <button
                                                onClick={() => { setOpen(false); router.push('/admin'); }}
                                                className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-text-main hover:bg-surface-2 transition-colors"
                                            >
                                                <ShieldCheck className="w-4 h-4 text-text-muted" />
                                                Admin
                                            </button>
                                        )}

                                        <button
                                            onClick={() => { setOpen(false); setShowSettings(true); }}
                                            className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-text-main hover:bg-surface-2 transition-colors"
                                        >
                                            <Settings className="w-4 h-4 text-text-muted" />
                                            Settings
                                        </button>

                                        <button
                                            onClick={() => { setOpen(false); setShowFriendsModal(true); }}
                                            className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-text-main hover:bg-surface-2 transition-colors"
                                        >
                                            <Users className="w-4 h-4 text-text-muted" />
                                            Add Friends
                                            {incomingRequests.length > 0 && (
                                                <span className="ml-auto min-w-[18px] h-[18px] rounded-full bg-primary text-white text-xs font-bold flex items-center justify-center px-1">
                                                    {incomingRequests.length}
                                                </span>
                                            )}
                                        </button>
                                    </div>

                                    {/* Sign out section */}
                                    <div className="border-t border-line-subtle mt-1.5">
                                        <button
                                            onClick={() => { setOpen(false); logout(); router.push('/'); }}
                                            className="flex items-center gap-3 w-full px-4 py-3 text-sm text-primary hover:bg-danger-soft transition-colors"
                                        >
                                            <LogOut className="w-4 h-4" />
                                            Sign out
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    ) : (
                        <div className="flex items-center gap-1.5 sm:gap-2">
                            <Link
                                href="/login"
                                className="inline-flex items-center h-9 px-3 sm:px-4 rounded-full text-sm font-medium leading-none text-text-main hover:bg-surface-3 transition-colors"
                            >
                                Log in
                            </Link>
                            <Link
                                href="/register"
                                className="inline-flex items-center h-9 px-3 sm:px-4 rounded-full text-sm font-medium leading-none bg-primary text-white hover:bg-primary-hover transition-colors shadow-sm"
                            >
                                Sign up
                            </Link>
                        </div>
                    )}
                </div>
            </header>


            {/* Friend Requests Modal */}
            {showFriendsModal && (
                <FriendRequestsModal onClose={() => setShowFriendsModal(false)} />
            )}

            {/* Unified Settings Modal */}
            {showSettings && (
                <SettingsModal
                    onClose={() => setShowSettings(false)}
                />
            )}
        </>
    );
}