import { useEffect } from 'react';
import { useAuthStore } from '@/store/useAuthStore';
import { syncPush } from '@/lib/push';

/**
 * Checks for an existing auth session on mount (via httpOnly cookie).
 * Wrap around page content in layout.tsx.
 */
export function AuthProvider({ children }: { children: React.ReactNode }) {
    const checkAuth = useAuthStore(s => s.checkAuth);
    const accountId = useAuthStore(s => (s.guestRoomId ? undefined : s.user?.id));

    useEffect(() => {
        checkAuth();
    }, [checkAuth]);

    // Push subscriptions belong to a session: after signing in again, bind
    // this browser's existing subscription to the new session.
    useEffect(() => {
        if (accountId) void syncPush();
    }, [accountId]);

    return <>{children}</>;
}
