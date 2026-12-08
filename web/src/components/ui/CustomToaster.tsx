import { Toaster } from '@/lib/toast';

/**
 * App-wide toaster: top-center, at most one visible toast, 1500 ms default
 * duration (same behaviour as the former react-hot-toast setup).
 */
export function CustomToaster() {
    return <Toaster duration={1500} max={1} />;
}
