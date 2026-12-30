import { useEffect, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from '@/lib/router';
import { Link } from '@/lib/router';
import Logo from '@/components/ui/Logo';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useAuthStore } from '@/store/useAuthStore';
import { loginWithPassword, warmUpKdf } from '@/lib/e2ee/account';
import { ChevronLeft } from '@/lib/icons';

const ALLOWED_PREFIXES = ['/room/', '/dashboard'];
function getSafeRedirect(url: string | null): string {
    if (!url || !url.startsWith('/') || url.includes('//') || url.includes('\\')) return '/dashboard';
    if (ALLOWED_PREFIXES.some(p => url.startsWith(p))) return url;
    return '/dashboard';
}

function LoginForm() {
    const [name, setName] = useState('');
    const [password, setPassword] = useState('');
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

        try {
            const res = await loginWithPassword(name.trim(), password);
            const data = res.data;

            if (!res.ok) {
                throw new Error(data.error || 'Failed to login');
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
        <div className="min-h-[calc(100dvh-var(--header-height))] flex flex-col items-center justify-center p-4">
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
                        <Logo className="w-16 h-16 shrink-0" />
                    </div>
                    <h1 className="text-2xl font-semibold text-text-main mb-2">Welcome back</h1>
                    <p className="text-text-muted text-sm">Sign in to your account to continue</p>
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
                            placeholder="Your username"
                            value={name}
                            onChange={(e) => setName(e.currentTarget.value)}
                            required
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
                        />
                    </div>

                    <Button type="submit" variant="primary" className="w-full mt-6" disabled={loading}>
                        {loading ? 'Signing in...' : 'Sign in'}
                    </Button>
                </form>

                <p className="mt-6 text-center text-sm text-text-muted">
                    Forgot your password? Ask an admin for a reset link.
                </p>
                <p className="mt-2 text-center text-sm text-text-muted">
                    Don&apos;t have an account?{' '}
                    <Link href={redirectTo !== '/dashboard' ? `/register?redirect=${encodeURIComponent(redirectTo)}` : '/register'} className="text-primary font-medium hover:underline">
                        Sign up
                    </Link>
                </p>
            </div>
        </div>
    );
}

export default function LoginPage() {
    return (
        <Suspense fallback={null}>
            <LoginForm />
        </Suspense>
    );
}
