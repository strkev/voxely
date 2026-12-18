/**
 * Stand-in for livekit-client in the Node tests: room-keys.ts only needs the
 * key provider base class. The keys handed to LiveKit are recorded, so tests
 * can check what media encryption would use.
 */
export class BaseKeyProvider {
    readonly installed: { material: CryptoKey; index?: number }[] = [];
    constructor(readonly options: Record<string, unknown>) {}
    protected onSetEncryptionKey(material: CryptoKey, _participant?: string, index?: number) {
        this.installed.push({ material, index });
    }
}

export function createKeyMaterialFromBuffer(raw: ArrayBuffer): Promise<CryptoKey> {
    return crypto.subtle.importKey('raw', raw, { name: 'HKDF' }, false, ['deriveBits', 'deriveKey']);
}
