import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { create, persist } from '@/lib/store';

const saved = (name: string) => JSON.parse(localStorage.getItem(name) ?? 'null')?.state;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test('many changes are saved once, with the last value', async () => {
    const useStore = create<{ volume: number; set: (v: number) => void }>()(persist(set => ({ volume: 1, set: volume => set({ volume }) }), { name: 'slider' }));
    await sleep(0);
    let writes = 0;
    const setItem = localStorage.setItem;
    localStorage.setItem = (k, v) => (writes++, setItem(k, v));
    for (let v = 0; v <= 50; v++) useStore.getState().set(v);
    assert.equal(useStore.getState().volume, 50, 'the change itself is immediate');
    assert.equal(writes, 0);
    await sleep(400);
    localStorage.setItem = setItem;
    assert.equal(writes, 1);
    assert.deepEqual(saved('slider'), { volume: 50 });
});

test('a change just before the page closes is not lost', async () => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    const g = globalThis as Record<string, unknown>;
    Object.assign(g, { window: page, document: page });
    try {
        const useStore = create<{ theme: string; set: (v: string) => void }>()(persist(set => ({ theme: 'light', set: theme => set({ theme }) }), { name: 'closing' }));
        await sleep(0);
        page.dispatchEvent(new Event('pagehide'));
        assert.equal(saved('closing'), undefined, 'nothing changed, nothing written');
        useStore.getState().set('dark');
        page.dispatchEvent(new Event('pagehide'));
        assert.deepEqual(saved('closing'), { theme: 'dark' });
        useStore.getState().set('system');
        page.hidden = true;
        page.dispatchEvent(new Event('visibilitychange'));
        assert.deepEqual(saved('closing'), { theme: 'system' });
    } finally {
        delete g.window;
        delete g.document;
    }
});
