import React, { useEffect, useRef, useState } from 'react';
import { Modal, ModalBody } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { SettingsToggle } from '@/components/ui/SettingsToggle';
import { Download, ShieldCheck, Timer, Trash2, Upload } from '@/lib/icons';
import { openGroupChat } from '@/lib/e2ee/group-chat';
import { loadWholeChat } from '@/lib/e2ee/chat-history';
import {
    ArchiveError, IMPORT_MAX_BYTES, archiveFileName, archiveText, isSealed, makeArchive, mergeArchives, openArchive, readArchive, sealArchive, type ArchiveChat,
} from '@/lib/e2ee/chat-archive';
import { onImported, readImport, writeImport } from '@/lib/e2ee/local-chat';
import { getAccountKeys } from '@/lib/e2ee/account';
import { logger } from '@/lib/log';
import { toast } from '@/lib/toast';
import { useAuthStore } from '@/store/useAuthStore';
import { friendIn, useGroupsStore, type Group } from '@/store/useGroupsStore';
import { expiryLabel } from '@/lib/chat-message';
import { ChatStorageSection } from './ChatStorage';

const log = logger('chat-privacy');

/** Where a chat's messages are kept, in a sentence (chat header and history start). */
export function storageNote(chat: Group): string {
    const goes = chat.expireAfter ? ` New messages disappear after ${expiryLabel(chat.expireAfter)}.` : '';
    if (chat.zeroKnowledge) return `Zero knowledge: messages are only kept on your devices.${goes}`;
    if (chat.kind === 'direct') return `Messages are stored end-to-end encrypted: only the two of you can read them.${goes}`;
    if (goes) return `Messages are stored end-to-end encrypted. New members can't read earlier messages.${goes}`;
    return "Messages stay end-to-end encrypted until the group is deleted. New members can't read earlier messages.";
}

const inputClass = 'w-full h-11 px-4 rounded-xl border border-line bg-surface text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:border-primary/50';
const rowClass = 'w-full flex items-center gap-3 px-4 py-3 text-left text-sm font-medium text-text-main transition-colors hover:bg-tint disabled:opacity-50';

/**
 * A chat's privacy settings: zero knowledge for everyone in it, and export
 * and import, which happen in this browser only.
 */
export function ChatPrivacySection({ chat }: { chat: Group }) {
    const me = useAuthStore(s => s.user);
    const direct = chat.kind === 'direct';
    const canSwitch = direct || chat.myRole !== 'member';
    const [dialog, setDialog] = useState<null | 'switch' | 'export'>(null);
    const [importFile, setImportFile] = useState<{ json: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const [imported, setImported] = useState(0);
    const fileRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        let gone = false;
        const count = async () => {
            const keys = me && await getAccountKeys(me.id);
            const n = keys ? readArchive(await readImport(keys, chat.id)).messages.length : 0;
            if (!gone) setImported(n);
        };
        void count();
        const off = onImported(id => { if (id === chat.id) void count(); });
        return () => {
            gone = true;
            off();
        };
    }, [chat.id, me]);

    if (!me) return null;

    const info: ArchiveChat = { id: chat.id, kind: chat.kind, name: chat.name, members: chat.members.map(m => ({ id: m.id, name: m.name })) };

    const applyImport = async (json: string, password: string): Promise<string | null> => {
        try {
            const keys = await getAccountKeys(me.id);
            if (!keys) return 'Sign in again to unlock your chats on this device';
            const archive = await openArchive(json, password, info);
            const n = readArchive(archive).messages.length;
            if (n === 0) return 'There are no messages in this backup';
            await writeImport(keys, chat.id, mergeArchives(await readImport(keys, chat.id), archive));
            toast.success(`${n} message${n === 1 ? '' : 's'} imported on this device`);
            return null;
        } catch (err) {
            log.warn('import', err);
            return err instanceof ArchiveError ? err.message : 'The backup could not be stored on this device';
        }
    };

    const pickFile = async (file: File | undefined) => {
        if (!file) return;
        if (file.size > IMPORT_MAX_BYTES) {
            toast.error('This file is too big for a chat backup');
            return;
        }
        const json = await file.text();
        try {
            if (isSealed(json)) {
                setImportFile({ json });
                return;
            }
        } catch (err) {
            toast.error((err as Error).message);
            return;
        }
        setBusy(true);
        const err = await applyImport(json, '');
        setBusy(false);
        if (err) toast.error(err);
    };

    const removeImported = async () => {
        const keys = await getAccountKeys(me.id);
        if (!keys) return;
        await writeImport(keys, chat.id, null);
        toast.success('Imported messages removed from this device');
    };

    return (
        <section className="flex flex-col gap-3">
            <SettingsToggle
                stacked
                icon={ShieldCheck}
                label="Zero knowledge"
                description={`Messages are only kept on your devices, not on the server. If someone is offline, a message waits on the server, end-to-end encrypted, until everyone in the chat has received it, for 30 days at most. Then it is deleted there. Applies to ${direct ? 'both of you' : 'everyone in the group'}.${canSwitch ? '' : " Only the group's admins can switch it."}`}
                value={chat.zeroKnowledge}
                disabled={!canSwitch || busy}
                onChange={() => setDialog('switch')}
            />

            <ExpirySetting chat={chat} userId={me.id} disabled={!canSwitch} />

            {!chat.zeroKnowledge && <ChatStorageSection chat={chat} userId={me.id} onExport={() => setDialog('export')} />}

            <div className="rounded-2xl border border-line-subtle bg-surface-2 overflow-hidden divide-y divide-line-subtle">
                <button type="button" className={rowClass} disabled={busy} onClick={() => setDialog('export')}>
                    <Download className="w-4 h-4 shrink-0 text-primary" />
                    <span className="min-w-0">
                        <span className="block">Export chat</span>
                        <span className="block text-xs font-normal text-text-muted">Save a backup or a readable copy</span>
                    </span>
                </button>
                <button type="button" className={rowClass} disabled={busy} onClick={() => fileRef.current?.click()}>
                    <Upload className="w-4 h-4 shrink-0 text-primary" />
                    <span className="min-w-0">
                        <span className="block">{busy ? 'Importing…' : 'Import backup'}</span>
                        <span className="block text-xs font-normal text-text-muted">Only on this device; nobody else sees it</span>
                    </span>
                </button>
                {imported > 0 && (
                    <button type="button" className={rowClass} onClick={() => void removeImported()}>
                        <Trash2 className="w-4 h-4 shrink-0 text-text-muted" />
                        <span className="min-w-0">
                            <span className="block">Remove imported messages</span>
                            <span className="block text-xs font-normal text-text-muted">{imported} on this device</span>
                        </span>
                    </button>
                )}
            </div>
            <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                aria-label="Chat backup file"
                onChange={e => {
                    void pickFile(e.currentTarget.files?.[0]);
                    e.currentTarget.value = ''; // the same file again is a new choice
                }}
            />

            {dialog === 'switch' && <SwitchDialog chat={chat} userId={me.id} onClose={() => setDialog(null)} />}
            {dialog === 'export' && <ExportDialog info={info} userId={me.id} onClose={() => setDialog(null)} />}
            {importFile && <PasswordDialog onClose={() => setImportFile(null)} onSubmit={password => applyImport(importFile.json, password)} />}
        </section>
    );
}

/** After how many seconds new messages disappear, as on the server (store.ExpiryChoices). */
const EXPIRY_CHOICES = [0, 86_400, 7 * 86_400, 30 * 86_400, 90 * 86_400];

function ExpirySetting({ chat, userId, disabled }: { chat: Group; userId: string; disabled: boolean }) {
    const [saving, setSaving] = useState<number | null>(null);
    const current = saving ?? chat.expireAfter ?? 0;
    const choose = async (seconds: number) => {
        if (seconds === current) return;
        setSaving(seconds);
        try {
            const keys = await openGroupChat(chat.id, userId, friendIn(chat, userId));
            if (!keys) throw new Error('Sign in again to unlock your chats on this device');
            await keys.setExpiry(seconds);
        } catch (err) {
            toast.error((err as Error).message);
        }
        await useGroupsStore.getState().fetchGroups();
        setSaving(null);
    };
    return (
        <div className="p-4 rounded-2xl border border-line-subtle bg-surface-2 flex flex-col gap-3">
            <h4 id="expiry-label" className="text-sm font-bold text-text-main flex items-center gap-2">
                <Timer className="w-4 h-4 text-primary" /> Disappearing messages
            </h4>
            <div role="radiogroup" aria-labelledby="expiry-label" className="flex flex-wrap gap-1.5">
                {EXPIRY_CHOICES.map(s => (
                    <button
                        key={s}
                        type="button"
                        role="radio"
                        aria-checked={s === current}
                        disabled={disabled || saving !== null}
                        onClick={() => void choose(s)}
                        className={`h-8 px-3 rounded-full border text-xs font-semibold transition-colors disabled:cursor-not-allowed ${s === current ? 'bg-primary border-primary text-white' : 'border-line bg-surface text-text-main hover:border-primary/40 disabled:opacity-50'}`}
                    >
                        {s ? expiryLabel(s) : 'Off'}
                    </button>
                ))}
            </div>
            <p className="text-xs leading-relaxed text-text-muted">
                New messages are deleted for everyone after this time, on the server and on your devices. Earlier messages stay, and exports leave disappearing messages out.
                {disabled ? " Only the group's admins can change it." : ''}
            </p>
        </div>
    );
}

function SwitchDialog({ chat, userId, onClose }: { chat: Group; userId: string; onClose: () => void }) {
    const [busy, setBusy] = useState(false);
    const on = !chat.zeroKnowledge;
    const confirm = async () => {
        setBusy(true);
        try {
            const keys = await openGroupChat(chat.id, userId, friendIn(chat, userId));
            if (!keys) throw new Error('Sign in again to unlock your chats on this device');
            await keys.setZeroKnowledge(on);
            onClose();
        } catch (err) {
            toast.error((err as Error).message);
            setBusy(false);
        }
        void useGroupsStore.getState().fetchGroups();
    };
    const li = 'pl-1';
    return (
        <Modal title={on ? 'Turn on zero knowledge?' : 'Turn off zero knowledge?'} onClose={onClose} layer="nested">
            <ModalBody className="flex flex-col gap-4">
                {on ? (
                    <ul className="list-disc pl-5 flex flex-col gap-2 text-sm text-text-main">
                        <li className={li}>Earlier messages move to everyone&apos;s devices too and are then deleted from the server.</li>
                        <li className={li}>A device only has the messages it received. To read the history on another device, export it here and import it there.</li>
                        <li className={li}>Clearing the browser&apos;s data deletes the history on that device. Export a backup if you want to be safe.</li>
                        <li className={li}>Reminders for events and countdowns stop working in this chat.</li>
                    </ul>
                ) : (
                    <p className="text-sm text-text-main">
                        New messages are stored on the server again, end-to-end encrypted. Earlier messages stay on your devices only.
                    </p>
                )}
                <div className="flex gap-2">
                    <Button variant="secondary" size="md" className="flex-1" onClick={onClose}>Cancel</Button>
                    <Button size="md" className="flex-1" disabled={busy} onClick={() => void confirm()}>{on ? 'Turn on' : 'Turn off'}</Button>
                </div>
            </ModalBody>
        </Modal>
    );
}

function save(name: string, type: string, content: string) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function ExportDialog({ info, userId, onClose }: { info: ArchiveChat; userId: string; onClose: () => void }) {
    const [format, setFormat] = useState<'backup' | 'text'>('backup');
    const [password, setPassword] = useState('');
    const [progress, setProgress] = useState<string | null>(null);

    const run = async (e: React.SyntheticEvent) => {
        e.preventDefault();
        setProgress('Loading messages…');
        try {
            const keys = await openGroupChat(info.id, userId);
            if (!keys) throw new Error('Sign in again to unlock your chats on this device');
            const all = await loadWholeChat(keys, n => setProgress(`Loading messages… ${n}`));
            const archive = makeArchive(info, all.view());
            if (archive.messages.length === 0) throw new Error('There are no messages to export yet');
            if (format === 'text') save(archiveFileName(archive, 'txt'), 'text/plain;charset=utf-8', archiveText(archive));
            else save(archiveFileName(archive, 'json'), 'application/json', await sealArchive(archive, password));
            toast.success(`${archive.messages.length} message${archive.messages.length === 1 ? '' : 's'} exported`);
            onClose();
        } catch (err) {
            log.warn('export', err);
            toast.error((err as Error).message);
            setProgress(null);
        }
    };

    const option = (value: 'backup' | 'text', label: string, hint: string) => (
        <label className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer ${format === value ? 'border-primary bg-primary/5' : 'border-line-subtle bg-surface-2'}`}>
            <input type="radio" name="export-format" className="mt-0.5 accent-[var(--color-primary)]" checked={format === value} onChange={() => setFormat(value)} />
            <span>
                <span className="block text-sm font-medium text-text-main">{label}</span>
                <span className="block text-xs text-text-muted">{hint}</span>
            </span>
        </label>
    );
    return (
        <Modal title="Export chat" onClose={onClose} layer="nested">
            <ModalBody>
                <form onSubmit={run} className="flex flex-col gap-3">
                    {option('backup', 'Backup', 'Can be imported again, on any of your devices')}
                    {option('text', 'Text file', 'To read or print; cannot be imported')}
                    {format === 'backup' && (
                        <label className="flex flex-col gap-1.5">
                            <span className="text-xs font-medium text-text-muted">Password for the file (optional)</span>
                            <input type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.currentTarget.value)} className={inputClass} />
                        </label>
                    )}
                    <p className="text-xs text-text-muted">
                        Disappearing messages are not exported.{' '}
                        {format === 'backup' && password
                            ? 'Without this password nobody can open the file, not even you. Voxely does not know it.'
                            : 'The file is not encrypted: anyone who has it can read the chat.'}
                    </p>
                    <Button type="submit" size="md" disabled={progress !== null}>{progress ?? 'Export'}</Button>
                </form>
            </ModalBody>
        </Modal>
    );
}

function PasswordDialog({ onSubmit, onClose }: { onSubmit: (password: string) => Promise<string | null>; onClose: () => void }) {
    const [password, setPassword] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    return (
        <Modal title="Import backup" onClose={onClose} layer="nested">
            <ModalBody>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={async e => {
                        e.preventDefault();
                        setBusy(true);
                        const err = await onSubmit(password);
                        setBusy(false);
                        if (err) setError(err);
                        else onClose();
                    }}
                >
                    <label className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-text-muted">This backup is protected. Its password:</span>
                        <input type="password" autoComplete="off" autoFocus value={password} onChange={e => setPassword(e.currentTarget.value)} className={inputClass} />
                    </label>
                    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
                    <Button type="submit" size="md" disabled={busy || !password}>{busy ? 'Opening…' : 'Import'}</Button>
                </form>
            </ModalBody>
        </Modal>
    );
}
