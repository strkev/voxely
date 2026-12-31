/**
 * Opens an IndexedDB database, or fails after a few seconds.
 *
 * Chrome sometimes never answers again when a page is left in the very moment
 * it creates a database; only restarting the browser helps. Nothing may wait
 * for that forever: the caller goes on without what is stored on this device.
 */
import { toast } from '@/lib/toast';

const LIMIT_MS = 5000;

/** Databases that did not answer in time and still have not. */
const stuck = new Set<string>();
let told = false;

export function openDatabase(name: string, stores: readonly string[], limit = LIMIT_MS): Promise<IDBDatabase> {
    if (stuck.has(name)) return Promise.reject(new Error('Storage does not respond'));
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 1);
        let late = false;
        const timer = setTimeout(() => {
            late = true;
            stuck.add(name);
            if (!told) toast.error("This browser's storage does not respond. Restart the browser if messages are missing.");
            told = true;
            reject(new Error('Storage does not respond'));
        }, limit);
        req.onupgradeneeded = () => stores.forEach(s => req.result.createObjectStore(s));
        req.onsuccess = () => {
            clearTimeout(timer);
            stuck.delete(name);
            if (late) req.result.close();
            else resolve(req.result);
        };
        req.onerror = () => {
            clearTimeout(timer);
            stuck.delete(name);
            reject(req.error);
        };
    });
}
