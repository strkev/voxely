import './setup';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

/** A server connection that can die silently, like after a change of networks. */
class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static all: FakeSocket[] = [];
    readyState = 0;
    sent: string[] = [];
    alive = true;
    knowsPing = true;
    onopen?: () => void;
    onmessage?: (e: { data: string }) => void;
    onclose?: (e: { code: number }) => void;
    constructor() {
        FakeSocket.all.push(this);
    }
    open() {
        this.readyState = 1;
        this.onopen?.();
    }
    send(m: string) {
        this.sent.push(m);
        if (this.alive && this.knowsPing && m === '{"t":"ping"}') queueMicrotask(() => this.onmessage?.({ data: '{"t":"pong"}' }));
    }
    close() {
        this.readyState = 2; // a dead connection never confirms
    }
}
const g = globalThis as Record<string, unknown>;
g.WebSocket = FakeSocket;
g.location = { protocol: 'https:', host: 'voxely.test' };

const settle = () => new Promise<void>(r => setImmediate(r));

test('a connection that died silently is replaced, a living one is kept', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const { realtime } = await import('@/lib/realtime');
    const events: string[] = [];
    for (const e of ['connect', 'disconnect', 'reconnect']) realtime.on(e, () => events.push(e));
    realtime.connect();
    const first = FakeSocket.all[0];
    first.open();
    for (let i = 0; i < 10; i++) {
        await settle();
        mock.timers.tick(15_000);
    }
    await settle();
    assert.equal(FakeSocket.all.length, 1, 'a living connection was replaced');

    first.alive = false;
    mock.timers.tick(15_000);
    mock.timers.tick(8_000);
    assert.equal(FakeSocket.all.length, 2);
    assert.equal(realtime.connected, false);
    FakeSocket.all[1].open();
    first.onclose?.({ code: 1006 }); // much later: must not disturb the new one
    assert.equal(realtime.connected, true);
    assert.deepEqual(events, ['connect', 'disconnect', 'reconnect']);
    realtime.disconnect();

    // An older server that does not know pings is not given up on.
    realtime.connect();
    const old = FakeSocket.all[2];
    old.knowsPing = false;
    old.open();
    mock.timers.tick(120_000);
    assert.equal(FakeSocket.all.length, 3);
    realtime.disconnect();
    mock.timers.reset();
});
