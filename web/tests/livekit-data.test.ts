import { test } from 'node:test';
import assert from 'node:assert/strict';
// The real, vendored LiveKit client (the other tests use a stub).
// @ts-expect-error: the bundle has no types next to it
import * as livekit from '../vendor/pkgs/livekit-client/dist/livekit-client.esm.mjs';

/**
 * useFileTransfer only takes streams that arrived encrypted, and LiveKit tells
 * by the mark the sender puts on each packet. LiveKit 2.22.0 forgot that mark,
 * and so does 2.26.3: every file would be refused. vendor/ carries upstream's
 * unreleased fix; this fails when an update drops it without bringing its own.
 */
async function sent(encrypted: boolean) {
    const room = new livekit.Room();
    const engine = room.engine;
    const packets: { value: { case: string; value: { encryptionType?: number } } }[] = [];
    engine.ensurePublisherConnected = async () => {};
    engine.reliableChannel.send = async () => {};
    engine.e2eeManager = {
        isDataChannelEncryptionEnabled: encrypted,
        encryptData: async (data: Uint8Array) => ({ payload: data, iv: new Uint8Array(12), keyIndex: 3 }),
    };
    const send = engine.sendDataPacket.bind(engine);
    engine.sendDataPacket = (packet: (typeof packets)[number], kind: unknown) => {
        packets.push(packet);
        return send(packet, kind);
    };
    const writer = await room.localParticipant.streamBytes({ name: 'a.txt', topic: 'file', totalSize: 3 });
    await writer.write(new Uint8Array([1, 2, 3]));
    await writer.close();
    return packets.map(p => p.value);
}

test('file packets are marked as encrypted: header, data and trailer', async () => {
    const packets = await sent(true);
    assert.equal(packets.length, 3);
    for (const p of packets) {
        assert.equal(p.case, 'encryptedPacket');
        assert.equal(p.value.encryptionType, livekit.Encryption_Type?.GCM ?? 1);
    }
});

test('without encryption nothing carries the mark', async () => {
    const packets = await sent(false);
    assert.equal(packets.length, 3);
    for (const p of packets) assert.notEqual(p.case, 'encryptedPacket');
});
