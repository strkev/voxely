/**
 * Utility functions for file transfer logic.
 * Security checks and hashing helpers (the transport is LiveKit byte streams).
 */

// ── Constants ────────────────────────────────────────────────────────────────
export const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MB
export const MAX_INCOMING_TRANSFERS = 4; // total concurrent incoming transfers
export const MAX_INCOMING_PER_SENDER = 2; // concurrent incoming transfers per sender
export const TRANSFER_TIMEOUT_MS = 60_000; // abandon a stream after 60 s without data
export const MAX_MEMORY_FILES = 10; // FIFO limit for active blob URLs
/** LiveKit byte-stream topic for files (the stream header carries name, size, SHA-256). */
export const FILE_STREAM_TOPIC = 'voxely-file';
/** Bytes handed to the stream writer at a time (LiveKit splits further); sets the progress steps. */
export const SEND_SLICE_SIZE = 256 * 1024;

// ── Types ────────────────────────────────────────────────────────────────────
export type FileTransferStatus = 'sending' | 'receiving' | 'complete' | 'error' | 'evicted';

export interface FileTransferInfo {
    transferId: string;
    fileName: string;
    fileSize: number;
    blobUrl?: string;
    progress: number; // 0-100
    status: FileTransferStatus;
    senderId: string;
    senderName: string;
    timestamp: string;
    error?: string;
}

// ── Blocked file extensions ──────────────────────────────────────────────────
export const BLOCKED_EXTENSIONS = new Set([
    'exe', 'bat', 'cmd', 'com', 'msi', 'scr', 'pif',
    'vbs', 'vbe', 'js', 'jse', 'ws', 'wsf', 'wsc', 'wsh',
    'ps1', 'ps1xml', 'ps2', 'ps2xml', 'psc1', 'psc2',
    'msp', 'mst', 'cpl', 'hta', 'inf', 'ins', 'isp',
    'reg', 'rgs', 'sct', 'shb', 'shs', 'lnk',
    'app', 'action', 'command', 'workflow',
    'sh', 'csh', 'ksh', 'out', 'run',
    'html', 'htm', 'xhtml', 'svg', 'xml',
    'swf', 'jar', 'class',
    'dll', 'sys', 'drv', 'ocx',
]);

// ── Magic Number signatures ──────────────────────────────────────────────────
export const DANGEROUS_MAGIC_NUMBERS: Array<{ name: string; bytes: number[] }> = [
    { name: 'Windows EXE/DLL (MZ)',       bytes: [0x4D, 0x5A] },
    { name: 'ELF executable',             bytes: [0x7F, 0x45, 0x4C, 0x46] },
    { name: 'Mach-O 32-bit',              bytes: [0xFE, 0xED, 0xFA, 0xCE] },
    { name: 'Mach-O 64-bit',              bytes: [0xFE, 0xED, 0xFA, 0xCF] },
    { name: 'Mach-O 32-bit (reverse)',     bytes: [0xCE, 0xFA, 0xED, 0xFE] },
    { name: 'Mach-O 64-bit (reverse)',     bytes: [0xCF, 0xFA, 0xED, 0xFE] },
    { name: 'Mach-O Universal Binary',    bytes: [0xCA, 0xFE, 0xBA, 0xBE] },
    { name: 'Java Class file',            bytes: [0xCA, 0xFE, 0xBA, 0xBE] },
    { name: 'Windows COM executable',     bytes: [0xE9] },
    { name: 'MS-DOS MZ (alt)',            bytes: [0x5A, 0x4D] },
    { name: 'Shell/Script (shebang)',     bytes: [0x23, 0x21] },
];

/** Check if the decrypted file bytes match any dangerous magic number signature */
export function hasDangerousMagicNumber(data: Uint8Array): string | null {
    if (data.length < 2) return null; // shortest signature is 1 byte but most are 2+
    for (const sig of DANGEROUS_MAGIC_NUMBERS) {
        if (sig.bytes.length > data.length) continue;
        let match = true;
        for (let i = 0; i < sig.bytes.length; i++) {
            if (data[i] !== sig.bytes[i]) { match = false; break; }
        }
        if (match) return sig.name;
    }
    return null;
}

// ── Security helpers ─────────────────────────────────────────────────────────

/** Sanitize filename to prevent path traversal, XSS, and filesystem issues */
export function sanitizeFileName(name: string): string {
    return name
        .replace(/[\/\\:*?"<>|]/g, '_')
        .replace(/\.\./g, '_')
        .replace(/^\.+/, '_')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .trim()
        .slice(0, 200)
        || 'unnamed_file';
}

/** Extract file extension (lowercase) from filename */
export function getFileExtension(name: string): string {
    const dotIndex = name.lastIndexOf('.');
    if (dotIndex < 0 || dotIndex === name.length - 1) return '';
    return name.slice(dotIndex + 1).toLowerCase();
}

/** Check if file extension is blocked */
export function isBlockedFileType(name: string): boolean {
    const ext = getFileExtension(name);
    if (!ext) return false;
    return BLOCKED_EXTENSIONS.has(ext);
}

// ── Hashing helper ───────────────────────────────────────────────────────────

export async function computeHash(data: Uint8Array): Promise<Uint8Array> {
    const hash = await crypto.subtle.digest('SHA-256', data.buffer as ArrayBuffer);
    return new Uint8Array(hash);
}

export function hashToBase64(hash: Uint8Array): string {
    let bin = '';
    for (const b of hash) bin += String.fromCharCode(b);
    return btoa(bin);
}

// ── UUID helper ──────────────────────────────────────────────────────────────
export function generateTransferId(): string {
    return crypto.randomUUID();
}
