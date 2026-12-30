/**
 * Voxely single-page app entry. Replaces the Next.js app router:
 * layout (providers, header, modals, toaster) + client-side routes.
 */
import { Component, render, type ComponentChildren } from 'preact';
import { lazy, Suspense } from 'preact/compat';
import { Redirect, usePathname } from '@/lib/router';
import { Header } from '@/components/ui/Header';
import { AuthProvider } from '@/components/AuthProvider';
import { ThemeProvider } from '@/components/ThemeProvider';
import { IncomingCallModal } from '@/components/IncomingCallModal';
import { CustomToaster } from '@/components/ui/CustomToaster';
import { FriendsProvider } from '@/components/FriendsProvider';
import GlobalError from '@/pages/error';
import Home from '@/pages/home';
import LoginPage from '@/pages/login';
import RegisterPage from '@/pages/register';
import GuestPage from '@/pages/guest';
import ResetPage from '@/pages/reset';
import { useAuthStore } from '@/store/useAuthStore';
import { logger } from '@/lib/log';
import { installErrorReporting } from '@/lib/error-report';
import { CallHost, ROOM_RE } from '@/components/call/CallHost';

const log = logger('app');

// Heavier pages are split into their own chunks.
const DashboardPage = lazy(() => import('@/pages/dashboard'));
const AdminPage = lazy(() => import('@/pages/admin'));

function Routes() {
    const path = usePathname();
    const guestRoomId = useAuthStore(s => s.guestRoomId);
    // The call itself is rendered by <CallHost> so it survives navigation.
    if (ROOM_RE.test(path)) return null;
    const page = path.replace(/\/$/, '') || '/';
    // Guests have nothing but their call.
    if (guestRoomId && page !== '/guest' && page !== '/reset') return <Redirect to={`/room/${guestRoomId}`} />;
    switch (page) {
        case '/guest':
            return <GuestPage />;
        case '/reset':
            return <ResetPage />;
        case '/':
            return <Home />;
        case '/login':
            return <LoginPage />;
        case '/register':
            return <RegisterPage />;
        case '/dashboard':
            return <DashboardPage />;
        case '/admin':
            return <AdminPage />;
        default:
            return <Redirect to="/" />;
    }
}

class ErrorBoundary extends Component<{ children: ComponentChildren }, { error: Error | null }> {
    state = { error: null as Error | null };
    static getDerivedStateFromError(error: Error) {
        return { error };
    }
    componentDidCatch(error: Error) {
        log.error('render error', error);
    }
    render() {
        if (this.state.error) {
            return <GlobalError error={this.state.error} reset={() => this.setState({ error: null })} />;
        }
        return this.props.children;
    }
}

const Spinner = () => (
    <div className="flex-1 flex items-center justify-center min-h-[50vh]">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
    </div>
);

function App() {
    return (
        <AuthProvider>
            <FriendsProvider>
                <ThemeProvider />
                <Header />
                <IncomingCallModal />
                <CustomToaster />
                <main className="flex-1 flex flex-col">
                    <ErrorBoundary>
                        <Suspense fallback={<Spinner />}>
                            <Routes />
                        </Suspense>
                    </ErrorBoundary>
                </main>
                <ErrorBoundary>
                    <CallHost fallback={<Spinner />} />
                </ErrorBoundary>
            </FriendsProvider>
        </AuthProvider>
    );
}

installErrorReporting();
render(<App />, document.getElementById('app')!);

if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(err => log.warn('ServiceWorker registration failed', err));
    });
}
