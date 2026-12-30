import { useCallback, useRef, useState, useEffect } from 'react';
import { Encryption_Type, type ByteStreamReader } from 'livekit-client';
import { useKeyManager, useRoomContext } from '@/lib/livekit-react';

import {
    MAX_FILE_SIZE,
    MAX_INCOMING_TRANSFERS,
    MAX_INCOMING_PER_SENDER,
    TRANSFER_TIMEOUT_MS,
    MAX_MEMORY_FILES,
    FILE_STREAM_TOPIC,
    SEND_SLICE_SIZE,
    type FileTransferInfo,
    hasDangerousMagicNumber,
    sanitizeFileName,
    isBlockedFileType,
    computeHash,
    hashToBase64,
    generateTransferId,
} from '@/lib/file-utils';
import { logger } from '@/lib/log';

const log = logger('file-transfer');

export interface UseFileTransferOptions {
    onIncomingTransfer?: (transfer: FileTransferInfo) => void;
    /** Groups: files belong to the group chat, which guests of the call do not get. */
    membersOnly?: boolean;
}

/** Thrown inside a receive loop to stop storing a stream (it is drained). */
class Rejected extends Error {}

// ── Hook ─────────────────────────────────────────────────────────────────────

/**
 * File transfer over LiveKit byte streams (topic FILE_STREAM_TOPIC). LiveKit
 * splits, orders and reassembles the data; with the room's end-to-end
 * encryption every packet – header with file name, chunks, trailer – is
 * AES-GCM encrypted with the room key. Streams that arrive unencrypted are
 * dropped. On top: size and type limits, a SHA-256 of the whole file (sent
 * in the stream header) and a magic-number check before a file is offered.
 */
export function useFileTransfer(options?: UseFileTransferOptions) {
    const room = useRoomContext();
    const km = useKeyManager();
    const membersOnly = !!options?.membersOnly;
    const membersOnlyRef = useRef(membersOnly);
    membersOnlyRef.current = membersOnly;
    const onIncomingRef = useRef(options?.onIncomingTransfer);
    onIncomingRef.current = options?.onIncomingTransfer;

    const [transfers, setTransfers] = useState<Map<string, FileTransferInfo>>(new Map());
    const activeIncoming = useRef(new Map<string, string>()); // transferId → sender identity
    const completedQueueRef = useRef<string[]>([]);
    const createdUrlsRef = useRef<Set<string>>(new Set());

    const setTransfer = useCallback((info: FileTransferInfo) => {
        setTransfers(prev => new Map(prev).set(info.transferId, info));
    }, []);

    const updateTransfer = useCallback((id: string, update: Partial<FileTransferInfo>) => {
        setTransfers(prev => {
            const existing = prev.get(id);
            if (!existing) return prev;
            return new Map(prev).set(id, { ...existing, ...update });
        });
    }, []);

    // ── Memory: keep at most MAX_MEMORY_FILES blob URLs (FIFO) ──────────────
    const evictOldestTransfer = useCallback(() => {
        if (completedQueueRef.current.length < MAX_MEMORY_FILES) return;
        const oldestId = completedQueueRef.current.shift();
        if (!oldestId) return;
        setTransfers(prev => {
            const existing = prev.get(oldestId);
            if (!existing?.blobUrl) return prev;
            try {
                URL.revokeObjectURL(existing.blobUrl);
                createdUrlsRef.current.delete(existing.blobUrl);
            } catch (e) {
                log.error('Failed to revoke evicted URL:', e);
            }
            return new Map(prev).set(oldestId, { ...existing, status: 'evicted', blobUrl: undefined });
        });
    }, []);

    /** Offers a verified file as a download (always as an opaque binary). */
    const completeWithBlob = useCallback((transferId: string, data: Uint8Array) => {
        const blobUrl = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }));
        createdUrlsRef.current.add(blobUrl);
        evictOldestTransfer();
        completedQueueRef.current.push(transferId);
        updateTransfer(transferId, { status: 'complete', progress: 100, blobUrl });
    }, [evictOldestTransfer, updateTransfer]);

    // ── Receive ──────────────────────────────────────────────────────────────
    useEffect(() => {
        const receive = async (reader: ByteStreamReader, { identity }: { identity: string }) => {
            const info = reader.info;
            const transferId = info.id;
            const participant = room.getParticipantByIdentity(identity);
            const senderName = participant?.name || identity;
            const fileName = sanitizeFileName(info.name ?? '');
            const fileSize = info.size ?? 0;
            const expectedHash = info.attributes?.sha256 ?? '';
            const base: FileTransferInfo = {
                transferId, fileName, fileSize, progress: 0, status: 'receiving',
                senderId: identity, senderName, timestamp: new Date().toISOString(),
            };

            // Idle timeout: a stalled stream is abandoned.
            const abort = new AbortController();
            let idle: ReturnType<typeof setTimeout> | undefined;
            const touch = () => {
                clearTimeout(idle);
                idle = setTimeout(() => abort.abort(new Error('Transfer timed out')), TRANSFER_TIMEOUT_MS);
            };

            // Checks before accepting anything.
            let reject: string | null = null;
            let visible = true; // show the rejection in the chat?
            const fromSender = [...activeIncoming.current.values()].filter(s => s === identity).length;
            if (info.encryptionType !== Encryption_Type.GCM) {
                reject = 'Blocked: not end-to-end encrypted';
                log.warn('unencrypted file stream rejected from', identity);
            } else if (!participant) {
                reject = 'Unknown sender';
                visible = false;
            } else if (membersOnlyRef.current && !km?.getSnapshot().members.some(m => m.userId === identity && !m.guest)) {
                reject = 'Not a group member';
                visible = false;
            } else if (activeIncoming.current.size >= MAX_INCOMING_TRANSFERS || fromSender >= MAX_INCOMING_PER_SENDER) {
                log.warn('too many concurrent transfers, rejecting', transferId);
                visible = false;
                reject = 'Too many transfers';
            } else if (isBlockedFileType(fileName)) {
                reject = 'Blocked: dangerous file type';
            } else if (!(fileSize > 0 && fileSize <= MAX_FILE_SIZE)) {
                reject = 'Invalid file size';
                visible = fileSize > MAX_FILE_SIZE;
            } else if (!/^[A-Za-z0-9+/]{43}=$/.test(expectedHash)) {
                reject = 'Missing integrity check';
            }

            const chunks: Uint8Array[] = [];
            let received = 0;
            let storing = reject === null;
            if (reject === null) {
                activeIncoming.current.set(transferId, identity);
                setTransfer(base);
                onIncomingRef.current?.(base);
            } else if (visible) {
                setTransfer({ ...base, status: 'error', error: reject });
            }

            try {
                touch();
                // Always read to the end: an unread stream would keep its data buffered.
                for await (const chunk of reader.withAbortSignal(abort.signal)) {
                    touch();
                    if (!storing) continue;
                    received += chunk.byteLength;
                    if (received > fileSize) {
                        storing = false;
                        chunks.length = 0;
                        throw new Rejected('Data size limit exceeded');
                    }
                    chunks.push(chunk);
                    updateTransfer(transferId, { progress: Math.min(99, Math.floor((received / fileSize) * 100)) });
                }
                if (reject !== null) return;
                if (received !== fileSize) throw new Rejected('Transfer incomplete');

                const data = new Uint8Array(received);
                let offset = 0;
                for (const c of chunks) {
                    data.set(c, offset);
                    offset += c.byteLength;
                }
                chunks.length = 0;
                if (hashToBase64(await computeHash(data)) !== expectedHash) {
                    log.error('Integrity check failed — file hash mismatch');
                    throw new Rejected('Integrity check failed');
                }
                const dangerousType = hasDangerousMagicNumber(data);
                if (dangerousType) {
                    log.error('Magic Number check failed — detected:', dangerousType);
                    throw new Rejected(`Blocked: detected ${dangerousType}`);
                }
                completeWithBlob(transferId, data);
            } catch (err) {
                chunks.length = 0;
                if (reject === null) {
                    const message = err instanceof Rejected || abort.signal.aborted
                        ? (err as Error).message
                        : 'Transfer failed';
                    if (!(err instanceof Rejected)) log.warn('receive failed', transferId, err);
                    updateTransfer(transferId, { status: 'error', error: message });
                }
                // Keep draining a stream we stopped storing, so LiveKit does not buffer it.
                if (err instanceof Rejected && !abort.signal.aborted) {
                    try {
                        for await (const _ of reader.withAbortSignal(abort.signal)) touch();
                    } catch {
                        /* stream ended or timed out */
                    }
                }
            } finally {
                clearTimeout(idle);
                activeIncoming.current.delete(transferId);
            }
        };

        const handler = (reader: ByteStreamReader, from: { identity: string }) => void receive(reader, from);
        room.registerByteStreamHandler(FILE_STREAM_TOPIC, handler);
        return () => room.unregisterByteStreamHandler(FILE_STREAM_TOPIC);
    }, [room, km, setTransfer, updateTransfer, completeWithBlob]);

    // Revoke blob URLs on unmount.
    useEffect(() => {
        const urls = createdUrlsRef.current;
        return () => {
            urls.forEach(url => {
                try {
                    URL.revokeObjectURL(url);
                } catch (e) {
                    log.error('Failed to revoke URL:', e);
                }
            });
            urls.clear();
        };
    }, []);

    // ── Send ─────────────────────────────────────────────────────────────────
    const sendFile = useCallback(
        async (file: File, senderName: string, senderId: string) => {
            if (file.size > MAX_FILE_SIZE) {
                throw new Error(`File too large. Maximum is ${MAX_FILE_SIZE / (1024 * 1024)} MB.`);
            }
            if (isBlockedFileType(file.name)) {
                throw new Error('This file type is not allowed for security reasons.');
            }
            // Data streams are only encrypted with E2EE set up (useSecureRoom
            // enables it before connecting); never send a file in the clear.
            if (!room.hasE2EESetup) {
                throw new Error('End-to-end encryption is not ready');
            }
            const fileData = new Uint8Array(await file.arrayBuffer());
            const dangerousType = hasDangerousMagicNumber(fileData);
            if (dangerousType) {
                throw new Error(`Blocked: file detected as ${dangerousType}`);
            }
            const sha256 = hashToBase64(await computeHash(fileData));
            let destinationIdentities: string[] | undefined;
            if (membersOnly) {
                const members = km?.getSnapshot().members.filter(m => !m.guest).map(m => m.userId) ?? [];
                // An empty list would mean everyone, so name at least ourselves.
                destinationIdentities = [...new Set([...members, room.localParticipant.identity])];
            }
            const safeFileName = sanitizeFileName(file.name);
            const transferId = generateTransferId();
            setTransfer({
                transferId, fileName: safeFileName, fileSize: file.size, progress: 0, status: 'sending',
                senderId, senderName, timestamp: new Date().toISOString(),
            });

            try {
                const writer = await room.localParticipant.streamBytes({
                    streamId: transferId,
                    topic: FILE_STREAM_TOPIC,
                    name: safeFileName,
                    mimeType: 'application/octet-stream',
                    totalSize: fileData.byteLength,
                    attributes: { sha256 },
                    destinationIdentities,
                });
                for (let offset = 0; offset < fileData.byteLength; offset += SEND_SLICE_SIZE) {
                    await writer.write(fileData.subarray(offset, offset + SEND_SLICE_SIZE));
                    const sent = Math.min(offset + SEND_SLICE_SIZE, fileData.byteLength);
                    updateTransfer(transferId, { progress: Math.min(99, Math.floor((sent / fileData.byteLength) * 100)) });
                }
                await writer.close();
                completeWithBlob(transferId, fileData);
            } catch (err) {
                log.error('Send failed:', err);
                updateTransfer(transferId, {
                    status: 'error',
                    error: err instanceof Error ? err.message : 'Send failed',
                });
            }
        },
        [room, km, membersOnly, setTransfer, updateTransfer, completeWithBlob],
    );

    return {
        transfers,
        sendFile,
        maxFileSize: MAX_FILE_SIZE,
    };
}
