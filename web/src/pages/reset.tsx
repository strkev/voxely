/**
 * /reset#<token>: choosing a new password with a one-time link from an admin.
 */
import { useEffect, useState } from 'react';
import { Link } from '@/lib/router';
import Logo from '@/components/ui/Logo';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { PasswordStrengthMeter } from '@/components/ui/PasswordStrengthMeter';
import { api } from '@/lib/api';
import { resetPassword, warmUpKdf } from '@/lib/e2ee/account';
import { isAcceptablePassword } from '@/lib/password-strength';
import { useHashToken } from '@/lib/use-hash-token';

type LinkState = { status: 'checking' } | { status: 'ok'; name: string } | { status: 'error'; message: string };

export default function ResetPage() {
    const token = useHashToken();
    const [link, setLink] = useState<LinkState>({ status: 'checking' });
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(warmUpKdf, []);

    useEffect(() => {
        if (!token) {
            setLink({ status: 'error', message: 'Open the link you were sent to choose a new password.' });
            return;
        }
        let alive = true;
        setLink({ status: 'checking' });
        setError('');
        void api<{ name: string }>('/api/auth/reset/check', { body: { token } }).then(r => {
            if (!alive) return;
            setLink(r.ok
                ? { status: 'ok', name: r.data.name }
                : { status: 'error', message: r.data.error ?? 'This link could not be checked.' });
        });
        return () => { alive = false; };
    }, [token]);

    const submit = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (busy || link.status !== 'ok') return;
        if (!isAcceptablePassword(password, [link.name])) {
            setError('Please choose a stronger password (at least “Medium”).');
            return;
        }
        if (password !== confirm) {
            setError('Passwords do not match');
            return;
        }
        setBusy(true);
        setError('');
        const r = await resetPassword(token, password);
        if (r.ok) {
            // A fresh start: nothing of whoever was signed in here before stays in memory.
            window.location.replace('/dashboard');
            return;
        }
        setBusy(false);
        if (r.status === 404) setLink({ status: 'error', message: r.data.error ?? 'This link is no longer valid.' });
        else setError(r.data.error ?? 'Could not set the password');
    };

    const text = link.status === 'ok' ? `For your account ${link.name}` : link.status === 'error' ? link.message : 'Checking the link…';

    return (
        <div className="min-h-[calc(100dvh-var(--header-height))] flex flex-col items-center justify-center p-4">
            <div className="w-full max-w-md bg-surface p-8 rounded-video shadow-flat border border-line-subtle text-center">
                <div className="flex justify-center mb-6">
                    <Logo className="w-16 h-16 shrink-0" />
                </div>
                <h1 className="text-2xl font-semibold text-text-main mb-2">{link.status === 'error' ? 'Link not valid' : 'Choose a new password'}</h1>
                <p className="text-text-muted text-sm" aria-live="polite">{text}</p>

                {link.status === 'ok' && (
                    <form onSubmit={submit} className="mt-8 space-y-4 text-left">
                        {error && <div role="alert" className="p-3 bg-danger-soft text-danger rounded-card text-sm text-center">{error}</div>}
                        {/* For password managers: which account the new password belongs to. */}
                        <input type="text" name="username" autoComplete="username" value={link.name} readOnly hidden />
                        <div>
                            <label htmlFor="new-password" className="block text-sm font-medium text-text-main mb-1.5 ml-1">New password</label>
                            <Input
                                id="new-password"
                                type="password"
                                value={password}
                                onChange={e => setPassword(e.currentTarget.value)}
                                required
                                minLength={10}
                                autoComplete="new-password"
                                aria-describedby="password-strength"
                                autoFocus
                            />
                            <PasswordStrengthMeter id="password-strength" password={password} userInputs={[link.name]} />
                        </div>
                        <div>
                            <label htmlFor="confirm-password" className="block text-sm font-medium text-text-main mb-1.5 ml-1">Confirm new password</label>
                            <Input
                                id="confirm-password"
                                type="password"
                                value={confirm}
                                onChange={e => setConfirm(e.currentTarget.value)}
                                required
                                minLength={10}
                                autoComplete="new-password"
                            />
                        </div>
                        <Button type="submit" className="w-full" disabled={busy}>{busy ? 'Saving…' : 'Set password and sign in'}</Button>
                        <p className="text-xs text-text-muted text-center leading-relaxed">
                            This signs you out on all other devices. Earlier messages in group chats can no longer be read,
                            because they were encrypted for your old password.
                        </p>
                    </form>
                )}

                {link.status === 'error' && (
                    <Link href="/login" className="inline-block mt-6 text-sm text-primary font-medium hover:underline">Go to sign in</Link>
                )}
            </div>
        </div>
    );
}
