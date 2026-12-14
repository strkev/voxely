/**
 * Voxely single-page app entry. Replaces the Next.js app router:
 * layout (providers, header, modals, toaster) + client-side routes.
 */
import { Component, render, type ComponentChildren } from 'preact';
import { lazy, Suspense } from 'preact/compat';
import { useEffect } from 'preact/hooks';
import { usePathname, navigate } from '@/lib/router';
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
import { hideSplash } from '@/lib/splash';
import { useAuthStore } from '@/store/useAuthStore';
import { useGroupsStore } from '@/store/useGroupsStore';
import { CallHost, ROOM_RE } from '@/components/call/CallHost';

const log = logger('app');

// Heavier pages are split into their own chunks.
const DashboardPage = lazy(() => import('@/pages/dashboard'));
const AdminPage = lazy(() => import('@/pages/admin'));

function Routes() {
    const path = usePathname();
    // The call itself is rendered by <CallHost> so it survives navigation.
    if (ROOM_RE.test(path)) return null;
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
        hideSplash(); // the error must be visible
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

/**
 * The loading screen goes when the app can show something real: the page's
 * code is there, sign-in is checked, and on the dashboard the groups are
 * loaded. Until then the app would only show a spinner, so the animation
 * takes the spinner's place and nothing waits for it.
 */
function SplashDone() {
    const path = usePathname();
    const authLoading = useAuthStore(s => s.isLoading);
    const signedIn = useAuthStore(s => !!s.user);
    const groupsLoaded = useGroupsStore(s => s.loaded);
    const ready = !authLoading && (!signedIn || path !== '/dashboard' || groupsLoaded);
    useEffect(() => {
        if (ready) requestAnimationFrame(hideSplash);
    }, [ready]);
    return null;
}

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
                            <SplashDone />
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
// Never longer than this, whatever happens while loading (e.g. offline).
setTimeout(hideSplash, 6_000);

if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(err => log.warn('ServiceWorker registration failed', err));
    });
}
