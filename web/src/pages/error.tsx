import { useRouter } from '@/lib/router';
import { AlertCircle, RotateCcw, Home } from '@/lib/icons';
import { Button } from '@/components/ui/Button';

export default function GlobalError({
    error,
    reset,
}: {
    error: Error & { digest?: string };
    reset: () => void;
}) {
    const router = useRouter();

    return (
        <div className="min-h-[60vh] flex items-center justify-center px-4">
            <div className="bg-surface border border-line-subtle rounded-2xl shadow-flat p-8 max-w-md w-full text-center flex flex-col items-center gap-5">
                <div className="w-14 h-14 rounded-full bg-danger-soft flex items-center justify-center">
                    <AlertCircle className="w-7 h-7 text-primary" />
                </div>

                <div>
                    <h2 className="text-xl font-semibold text-text-main mb-1">
                        Something went wrong
                    </h2>
                    <p className="text-sm text-text-muted leading-relaxed">
                        An unexpected error occurred. Try again or return to the dashboard.
                    </p>
                </div>

                {process.env.NODE_ENV === "development" && (
                    <pre className="w-full text-left text-xs text-danger bg-danger-soft rounded-xl p-3 overflow-auto max-h-32">
                        {error.message}
                    </pre>
                )}

                <div className="flex gap-3 w-full mt-1">
                    <Button variant="secondary" size="md" className="flex-1" onClick={() => router.push("/dashboard")}>
                        <Home className="w-4 h-4" />
                        Dashboard
                    </Button>
                    <Button size="md" className="flex-1" onClick={() => reset()}>
                        <RotateCcw className="w-4 h-4" />
                        Try Again
                    </Button>
                </div>
            </div>
        </div>
    );
}
