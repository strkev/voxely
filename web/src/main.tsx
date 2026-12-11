/**
 * Voxely single-page app entry. Replaces the Next.js app router:
 * layout (providers, header, modals, toaster) + client-side routes.
 */
import { Component, render, type ComponentChildren } from 'preact';
import { lazy, Suspense } from 'preact/compat';
import { useEffect } from 'preact/hooks';
import { ParamsProvider, usePathname, navigate } from '@/lib/router';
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
import { logger } from '@/lib/log';
import { installErrorReporting } from '@/lib/error-report';

const log = logger('app');

// Heavier pages are split into their own chunks.
const DashboardPage = lazy(() => import('@/pages/dashboard'));
const RoomPage = lazy(() => import('@/pages/room'));
const AdminPage = lazy(() => import('@/pages/admin'));

const ROOM_RE = /^\/room\/([A-Za-z0-9_-]{22})\/?$/;

function Routes() {
    const path = usePathname();
    const room = ROOM_RE.exec(path);
    if (room) {
        return (
            <ParamsProvider value={{ roomId: room[1] }}>
                <RoomPage key={room[1]} />
            </ParamsProvider>
        );
    }
    switch (path.replace(/\/$/, '') || '/') {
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
            return <NotFound />;
    }
}

function NotFound() {
    useEffect(() => navigate('/', true), []);
    return null;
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
