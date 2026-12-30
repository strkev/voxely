/**
 * /guest#<token>: joining a call without an account. The token is in the URL
 * fragment, so it never reaches a server log.
 */
import { useEffect, useState } from 'react';
import { Link, Redirect } from '@/lib/router';
import Logo from '@/components/ui/Logo';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { api } from '@/lib/api';
import { joinAsGuest } from '@/lib/guest';
import { useAuthStore, type GuestEndReason } from '@/store/useAuthStore';

const ENDED: Record<GuestEndReason, { title: string; text: string }> = {
    left: { title: 'You left the call', text: 'To come back, ask for a new guest link.' },
    removed: { title: 'You were removed from the call', text: 'Someone in the call ended your visit.' },
    ended: { title: 'The call has ended', text: 'To join another call, ask for a new guest link.' },
};

function useHashToken(): string {
    const read = () => window.location.hash.slice(1);
    const [token, setToken] = useState(read);
    useEffect(() => {
        const update = () => setToken(read());
        window.addEventListener('hashchange', update);
        return () => window.removeEventListener('hashchange', update);
    }, []);
    return token;
}

type LinkState = { status: 'checking' } | { status: 'ok'; inviter: string } | { status: 'error'; message: string };

export default function GuestPage() {
    const { user, guestRoomId, guestEnded, isLoading } = useAuthStore();
    const token = useHashToken();
    const [link, setLink] = useState<LinkState>({ status: 'checking' });
    const [name, setName] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!token) return;
        let alive = true;
        setLink({ status: 'checking' });
        setError('');
        void api<{ inviter: string }>('/api/guest/check', { body: { token } }).then(r => {
            if (!alive) return;
            setLink(r.ok
                ? { status: 'ok', inviter: r.data.inviter }
                : { status: 'error', message: r.data.error ?? 'This link could not be checked.' });
        });
        return () => { alive = false; };
    }, [token]);

    if (isLoading) return null;
    if (!token && guestRoomId) return <Redirect to={`/room/${guestRoomId}`} />;

    const submit = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setError('');
        const err = await joinAsGuest(token, name.trim());
        if (err) {
            setError(err);
            setBusy(false);
        }
    };

    let title = 'Join as a guest';
    let text = '';
    let form = false;
    if (!token) {
        const ended = guestEnded ? ENDED[guestEnded] : null;
        title = ended?.title ?? 'Guest link needed';
        text = ended?.text ?? 'Open the link you were sent to join a call without an account.';
    } else if (user && !guestRoomId) {
        title = 'You are signed in';
        text = `Guest links are for people without an account. Ask to be invited as ${user.name}, or open the link in a private window.`;
    } else if (link.status === 'error') {
        title = 'Link not valid';
        text = link.message;
    } else if (link.status === 'ok') {
        text = `${link.inviter} invites you to a call. You don't need an account.`;
        form = true;
    } else {
        text = 'Checking the link…';
    }

    return (
        <div className="min-h-[calc(100dvh-var(--header-height))] flex flex-col items-center justify-center p-4">
            <div className="w-full max-w-md bg-surface p-8 rounded-video shadow-flat border border-line-subtle text-center">
                <div className="flex justify-center mb-6">
                    <Logo className="w-16 h-16 shrink-0" />
                </div>
                <h1 className="text-2xl font-semibold text-text-main mb-2">{title}</h1>
                <p className="text-text-muted text-sm" aria-live="polite">{text}</p>

                {form && (
                    <form onSubmit={submit} className="mt-8 space-y-4 text-left">
                        {error && <div role="alert" className="p-3 bg-danger-soft text-danger rounded-card text-sm text-center">{error}</div>}
                        <div>
                            <label htmlFor="guest-name" className="block text-sm font-medium text-text-main mb-1.5 ml-1">Your name</label>
                            <Input
                                id="guest-name"
                                type="text"
                                placeholder="How others see you"
                                value={name}
                                onChange={e => setName(e.currentTarget.value)}
                                minLength={2}
                                maxLength={32}
                                autoComplete="given-name"
                                autoFocus
                                required
                            />
                        </div>
                        <Button type="submit" className="w-full" disabled={busy}>{busy ? 'Joining…' : 'Join call'}</Button>
                        <p className="text-xs text-text-muted text-center leading-relaxed">
                            Your name and what you say or write are not stored on the server. The call is end-to-end encrypted.
                        </p>
                    </form>
                )}

                {!form && user && !guestRoomId && (
                    <Link href="/dashboard" className="inline-block mt-6 text-sm text-primary font-medium hover:underline">Go to the dashboard</Link>
                )}
            </div>
        </div>
    );
}
