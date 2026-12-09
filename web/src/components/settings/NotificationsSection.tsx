import React, { useEffect, useState } from 'react';
import { disablePush, enablePush, getPushState, type PushState } from '@/lib/push';
import { SettingsToggle } from '@/components/ui/SettingsToggle';
import { Phone } from '@/lib/icons';

const HINTS: Partial<Record<PushState, string>> = {
    'needs-install': 'On iPhone and iPad: open Voxely in Safari, tap Share → "Add to Home Screen", then enable notifications in the installed app.',
    unsupported: 'This browser does not support push notifications.',
    unavailable: 'Push notifications are not available on this server.',
    denied: 'Notifications are blocked for Voxely. Allow them in the browser or system settings, then try again.',
};

/** Push notifications for calls, invites and friend requests while Voxely is closed. */
export function NotificationsSection() {
    const [state, setState] = useState<PushState | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        void getPushState().then(setState);
    }, []);

    const toggle = async () => {
        setBusy(true);
        setError('');
        if (state === 'on') {
            await disablePush();
        } else {
            const err = await enablePush();
            if (err) setError(err);
        }
        setState(await getPushState());
        setBusy(false);
    };

    const usable = state === 'on' || state === 'off';
    return (
        <div className="space-y-3">
            <div className={usable && !busy ? '' : 'opacity-60 pointer-events-none'}>
                <SettingsToggle
                    label="Push Notifications"
                    description="Ring and notify on this device when Voxely is closed: calls, room invites, friend requests"
                    value={state === 'on'}
                    onChange={toggle}
                    icon={Phone}
                />
            </div>
            {state && HINTS[state] && <p className="text-xs text-text-muted px-1 leading-relaxed">{HINTS[state]}</p>}
            {error && <div className="p-3 bg-danger-soft text-danger rounded-2xl text-xs text-center">{error}</div>}
        </div>
    );
}
