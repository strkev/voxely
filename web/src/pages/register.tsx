import { useEffect, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from '@/lib/router';
import { Link } from '@/lib/router';
import Image from '@/lib/img';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useAuthStore } from '@/store/useAuthStore';
import { registerWithPassword, warmUpKdf } from '@/lib/e2ee/account';
import { isAcceptablePassword } from '@/lib/password-strength';
import { PasswordStrengthMeter } from '@/components/ui/PasswordStrengthMeter';
import { ChevronLeft } from '@/lib/icons';

const ALLOWED_PREFIXES = ['/room/', '/dashboard'];
function getSafeRedirect(url: string | null): string {
    if (!url || !url.startsWith('/') || url.includes('//') || url.includes('\\')) return '/dashboard';
    if (ALLOWED_PREFIXES.some(p => url.startsWith(p))) return url;
    return '/dashboard';
}

export default function RegisterPage() {
    return (
        <Suspense fallback={null}>
            <RegisterForm />
        </Suspense>
    );
}

function RegisterForm() {
    const [name, setName] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    // Invite links look like /register?invite=K7QM-2XPA-9DRT
    const [inviteCode, setInviteCode] = useState(() => new URLSearchParams(location.search).get('invite')?.slice(0, 64) ?? '');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);

    const router = useRouter();
    const searchParams = useSearchParams();
    const redirectTo = getSafeRedirect(searchParams.get('redirect'));
    const setAuth = useAuthStore((state) => state.setAuth);
    useEffect(warmUpKdf, []);

    const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        setLoading(true);
        setError('');

        if (!isAcceptablePassword(password, [name])) {
            setError('Please choose a stronger password (at least “Medium”).');
            setLoading(false);
            return;
        }
        if (password !== confirmPassword) {
            setError('Passwords do not match');
            setLoading(false);
            return;
        }

        try {
            const res = await registerWithPassword(name.trim(), password, inviteCode);
            const data = res.data;

            if (!res.ok) {
                throw new Error(data.error || 'Failed to register');
            }

            setAuth(data.user);
            router.push(redirectTo);
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : 'Unknown error');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex flex-col items-center justify-center p-4">
            <div className="w-full max-w-md mb-6">
                <button
                    onClick={() => router.push('/')}
                    className="flex items-center gap-1.5 text-sm text-text-muted hover:text-text-main transition-colors"
                >
                    <ChevronLeft className="w-4 h-4" />
                    Back
                </button>
            </div>
            <div className="w-full max-w-md bg-surface p-8 rounded-video shadow-flat border border-line-subtle">
                <div className="text-center mb-8">
                    <div className="flex justify-center mb-6">
                        <Image src="/logo_192x192.png" alt="Voxely Logo" width={64} height={64} priority className="w-16 h-16 object-contain logo-dark-mode" />
                    </div>
                    <h1 className="text-2xl font-semibold text-text-main mb-2">Create an account</h1>
                    <p className="text-text-muted text-sm">Join to start your real-time communication</p>
                </div>

                {error && (
                    <div className="mb-4 p-3 bg-danger-soft text-danger rounded-card text-sm text-center">
                        {error}
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div>
                        <label className="block text-sm font-medium text-text-main mb-1.5 ml-1">Username</label>
                        <Input
                            type="text"
                            placeholder="Choose a username"
                            value={name}
                            onChange={(e) => setName(e.currentTarget.value)}
                            required
                            maxLength={50}
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-text-main mb-1.5 ml-1">Password</label>
                        <Input
                            type="password"
                            placeholder="••••••••"
                            value={password}
                            onChange={(e) => setPassword(e.currentTarget.value)}
                            required
                            minLength={10}
                            autoComplete="new-password"
                            aria-describedby="password-strength"
                        />
                        <PasswordStrengthMeter id="password-strength" password={password} userInputs={[name]} />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-text-main mb-1.5 ml-1">Confirm Password</label>
                        <Input
                            type="password"
                            placeholder="••••••••"
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.currentTarget.value)}
                            required
                            minLength={10}
                            autoComplete="new-password"
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-text-main mb-1.5 ml-1">Invitation Code</label>
                        <Input
                            type="text"
                            placeholder="Enter your invite code"
                            value={inviteCode}
                            onChange={(e) => setInviteCode(e.currentTarget.value)}
                            required
                        />
                    </div>

                    <Button type="submit" variant="primary" className="w-full mt-6" disabled={loading}>
                        {loading ? 'Creating account...' : 'Sign up'}
                    </Button>
                </form>

                <p className="mt-6 text-center text-sm text-text-muted">
                    Already have an account?{' '}
                    <Link href={redirectTo !== '/dashboard' ? `/login?redirect=${encodeURIComponent(redirectTo)}` : '/login'} className="text-primary font-medium hover:underline">
                        Sign in
                    </Link>
                </p>
            </div>
        </div>
    );
}
