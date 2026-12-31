import React, { useRef, useState, useCallback, KeyboardEvent, ClipboardEvent } from 'react';
import { Send, Paperclip, Check, Pencil, Plus, Reply, X, ChartColumn, CalendarDays, CalendarSearch, ListChecks, Dices, Timer } from '@/lib/icons';
import { draftOf, keepDraft } from '@/lib/drafts';
import type { CardKind, ChatMention } from '@/lib/chat-message';
import type { RandomMode } from './cards/CardComposer';
import type { ChatMessage } from '@/components/room/RoomTopbar';
import { previewText } from './utils';
import { toast } from '@/lib/toast';
import { isBlockedFileType } from '@/lib/file-utils';

/** Replying to a message, or editing an own one. */
export interface Compose {
    mode: 'reply' | 'edit';
    msg: ChatMessage;
}

interface ChatInputProps {
    /** Whose draft this is. */
    chatId: string;
    /** Horizontal padding (the chat's column). */
    className?: string;
    connected: boolean;
    isDark: boolean;
    /** Resolves to false if it could not be sent. */
    sendMessage: (text: string) => Promise<boolean>;
    sendTyping?: (isTyping: boolean) => void;
    onSendFile?: (file: File) => void;
    maxFileSize: number;
    compose?: Compose | null;
    onCancelCompose?: () => void;
    currentUserId?: string;
    /** Opens the composer of a poll or card ("/event Gaming night" passes the title). */
    onCreateCard?: (kind: 'poll' | CardKind, opts?: { title?: string; mode?: RandomMode }) => void;
    /** Cards that can be created here (polls always can). */
    cardKinds?: CardKind[];
    /** No file sending here or now: why (shown greyed out in the + menu, and when pasting one). */
    fileUnavailable?: string;
    /** Who can be mentioned with @ (not the user). */
    mentionables?: ChatMention[];
}

/** "@na" right before the caret: what is typed after the @, and where the @ is. */
function mentionAt(text: string, caret: number): { at: number; query: string } | null {
    const before = text.slice(0, caret);
    const at = before.lastIndexOf('@');
    if (at === -1 || /[\p{L}\p{N}_.-]/u.test(before[at - 1] ?? '')) return null;
    const query = before.slice(at + 1);
    if (query.length > 32 || /[\n@]/.test(query) || query.startsWith(' ')) return null;
    return { at, query };
}

type Icon = React.ComponentType<{ className?: string }>;
const CARDS: Record<'poll' | CardKind, { label: string; hint: string; icon: Icon }> = {
    poll: { label: 'Poll', hint: 'Let everyone vote', icon: ChartColumn },
    event: { label: 'Event', hint: 'A date with RSVPs and a reminder', icon: CalendarDays },
    when: { label: 'Find a date', hint: 'When can everyone?', icon: CalendarSearch },
    checklist: { label: 'Checklist', hint: 'A to-do list everyone can tick', icon: ListChecks },
    random: { label: 'Random', hint: 'Who?, coin or dice – fair for everyone', icon: Dices },
    countdown: { label: 'Countdown', hint: 'Counts down, notifies at the end', icon: Timer },
};

/** Slash commands, typed at the start of the box; the first of a kind is its main name. */
const COMMANDS: { name: string; kind: 'poll' | CardKind; mode?: RandomMode; hint?: string; alias?: boolean }[] = [
    { name: 'poll', kind: 'poll' },
    { name: 'vote', kind: 'poll', alias: true },
    { name: 'event', kind: 'event' },
    { name: 'when', kind: 'when' },
    { name: 'checklist', kind: 'checklist' },
    { name: 'todo', kind: 'checklist', alias: true },
    { name: 'random', kind: 'random' },
    { name: 'who', kind: 'random', mode: 'pick', hint: 'Draw who has to do it', alias: true },
    { name: 'coin', kind: 'random', mode: 'coin', hint: 'Flip a coin', alias: true },
    { name: 'dice', kind: 'random', mode: 'dice', hint: 'Roll a dice, any range', alias: true },
    { name: 'countdown', kind: 'countdown' },
    { name: 'timer', kind: 'countdown', alias: true },
];
const COMMAND_RE = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i;

export function ChatInput({
    chatId,
    className = 'px-3',
    connected,
    isDark,
    sendMessage,
    sendTyping,
    onSendFile,
    maxFileSize,
    compose = null,
    onCancelCompose,
    currentUserId,
    onCreateCard,
    cardKinds = [],
    fileUnavailable,
    mentionables = [],
}: ChatInputProps) {
    const available = (kind: 'poll' | CardKind) => !!onCreateCard && (kind === 'poll' || cardKinds.includes(kind));
    const [selected, setSelected] = useState(0);
    const [draft, setText] = useState(() => draftOf(chatId));
    const [plusOpen, setPlusOpen] = useState(false);
    const plusRef = useRef<HTMLDivElement>(null);
    const editing = compose?.mode === 'edit';
    // What is typed stays with the chat; a text being edited is not a draft.
    const setDraft = (text: string) => {
        setText(text);
        if (!editing) keepDraft(chatId, text);
    };
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // 3 lines × (14px font × 1.625 leading) ≈ 68px
    const MAX_HEIGHT_PX = 68;

    const resizeTextarea = (el: HTMLTextAreaElement) => {
        el.style.height = 'auto';
        el.style.height = Math.min(el.scrollHeight, MAX_HEIGHT_PX) + 'px';
    };

    // A draft may have several lines.
    React.useLayoutEffect(() => {
        if (textareaRef.current?.value) resizeTextarea(textareaRef.current);
    }, []);

    const resetBox = () => {
        setDraft('');
        if (textareaRef.current) textareaRef.current.style.height = 'auto';
    };

    // "/" shows the commands above the box, narrowed with every letter typed.
    const typed = !editing && onCreateCard && /^\/[a-z]*$/i.test(draft) ? draft.slice(1).toLowerCase() : null;
    const suggestions = typed === null
        ? []
        : COMMANDS.filter(c => available(c.kind) && c.name.startsWith(typed) && (typed !== '' || !c.alias));
    // "@" suggests members, narrowed while typing (names may have spaces).
    const [caret, setCaret] = useState(0);
    const [mentionOff, setMentionOff] = useState<number | null>(null);
    const mention = typed === null && mentionables.length ? mentionAt(draft, caret) : null;
    const people = mention && mention.at !== mentionOff
        ? mentionables
            .filter(m => m.name.toLowerCase().startsWith(mention.query.toLowerCase()))
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
            .slice(0, 6)
        : [];
    const listLength = suggestions.length || people.length;
    const pick = Math.min(selected, Math.max(0, listLength - 1));
    const insertMention = (m: ChatMention) => {
        if (!mention) return;
        const after = draft.slice(caret).replace(/^\S*/, '');
        const head = `${draft.slice(0, mention.at)}@${m.name} `;
        const next = (head + after.replace(/^ /, '')).slice(0, 500);
        setDraft(next);
        setSelected(0);
        const pos = Math.min(head.length, next.length);
        setCaret(pos);
        requestAnimationFrame(() => {
            const el = textareaRef.current;
            if (!el) return;
            el.focus();
            el.setSelectionRange(pos, pos);
            resizeTextarea(el);
        });
    };
    const runCommand = (c: (typeof COMMANDS)[number], title?: string) => {
        resetBox();
        onCreateCard?.(c.kind, { title: title?.trim() || undefined, mode: c.mode });
    };

    const handleSend = () => {
        const text = draft.trim();
        if (!text) return;
        const m = !editing && onCreateCard ? text.match(COMMAND_RE) : null;
        const command = m && COMMANDS.find(c => c.name === m[1].toLowerCase() && available(c.kind));
        if (m && command) {
            runCommand(command, m[2]);
            return;
        }
        void sendMessage(text).then(sent => {
            if (sent) return;
            // Not lost, even if another chat is open by now; what was typed since stays.
            if (!editing && !draftOf(chatId)) keepDraft(chatId, text);
            setText(d => d || text);
        });
        if (sendTyping) sendTyping(false);
        setDraft('');
        if (typingTimeoutRef.current) {
            clearTimeout(typingTimeoutRef.current);
            typingTimeoutRef.current = null;
        }
        // Reset height back to 1 line after send
        if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
            textareaRef.current.focus();
        }
    };

    // Editing puts the old text in the box; leaving edit mode brings the draft back.
    // Replying keeps the draft. Both move the focus to the box.
    const composeKey = compose ? `${compose.mode}:${compose.msg.id}` : '';
    const wasEditing = useRef(false);
    React.useLayoutEffect(() => {
        const el = textareaRef.current;
        if (compose?.mode === 'edit') {
            setText(compose.msg.text);
            wasEditing.current = true;
        } else if (wasEditing.current) {
            setText(draftOf(chatId));
            wasEditing.current = false;
            if (el) requestAnimationFrame(() => resizeTextarea(el));
        }
        if (compose && el) {
            el.focus();
            requestAnimationFrame(() => {
                resizeTextarea(el);
                el.setSelectionRange(el.value.length, el.value.length);
            });
        }
    }, [composeKey]);

    const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Escape' && compose) {
            e.preventDefault();
            e.stopPropagation(); // the dashboard chat would close on Escape
            onCancelCompose?.();
            return;
        }
        if (listLength && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setSelected((pick + (e.key === 'ArrowDown' ? 1 : listLength - 1)) % listLength);
            return;
        }
        if (people.length && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) {
            e.preventDefault();
            insertMention(people[pick]);
            return;
        }
        if (people.length && e.key === 'Escape' && mention) {
            e.preventDefault();
            e.stopPropagation();
            setMentionOff(mention.at);
            return;
        }
        if (suggestions.length && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) {
            e.preventDefault();
            if (e.key === 'Tab') setDraft(`/${suggestions[pick].name} `);
            else runCommand(suggestions[pick]);
            return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };

    // The + menu closes on a click elsewhere or Escape.
    React.useEffect(() => {
        if (!plusOpen) return;
        const onDown = (e: PointerEvent) => {
            if (!plusRef.current?.contains(e.target as Node)) setPlusOpen(false);
        };
        const onKey = (e: globalThis.KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.stopImmediatePropagation();
            setPlusOpen(false);
        };
        document.addEventListener('pointerdown', onDown);
        window.addEventListener('keydown', onKey, true);
        return () => {
            document.removeEventListener('pointerdown', onDown);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [plusOpen]);

    const fileLimit = `${Math.round(maxFileSize / (1024 * 1024))} MB`;
    const plusItems: { label: string; hint: string; icon: Icon; run: () => void; disabled?: boolean }[] = [
        ...(['poll', 'event', 'when', 'checklist', 'random', 'countdown'] as const).filter(available).map(kind => ({
            ...CARDS[kind],
            run: () => onCreateCard?.(kind),
        })),
        ...(onSendFile ? [{ label: 'File', hint: `Up to ${fileLimit}, E2EE`, icon: Paperclip as Icon, run: () => fileInputRef.current?.click() }]
            : fileUnavailable ? [{ label: 'File', hint: fileUnavailable, icon: Paperclip as Icon, run: () => {}, disabled: true }] : []),
    ];

    const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        let val = e.currentTarget.value;
        if (val.length > 500) {
            val = val.slice(0, 500);
            toast.error('Message limit is 500 characters', { id: 'chat-limit' });
        }
        
        setDraft(val);
        setSelected(0);
        setCaret(e.currentTarget.selectionStart ?? val.length);
        if (!val.includes('@')) setMentionOff(null);
        resizeTextarea(e.currentTarget);

        if (sendTyping) {
            if (val.length > 0) {
                sendTyping(true);
                if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
                typingTimeoutRef.current = setTimeout(() => {
                    sendTyping(false);
                }, 3000);
            } else {
                sendTyping(false);
                if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
            }
        }
    };

    const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        
        for (let i = 0; i < items.length; i++) {
            if (items[i].type.indexOf('image') !== -1 || items[i].kind === 'file') {
                const file = items[i].getAsFile();
                if (file && onSendFile) {
                    e.preventDefault();
                    
                    if (file.size > maxFileSize) {
                        toast.error(`File too large (max ${Math.round(maxFileSize / (1024 * 1024))} MB)`);
                        return;
                    }
                    
                    if (isBlockedFileType(file.name)) {
                        toast.error('This file type is not allowed');
                        return;
                    }

                    onSendFile(file);
                    return;
                }
            }
        }

        const pastedText = e.clipboardData?.getData('text') ?? '';
        // Text copied from some programs comes with a picture of it: that is pasted as text.
        if (!pastedText && !onSendFile && fileUnavailable && [...items].some(i => i.kind === 'file')) {
            e.preventDefault();
            toast.error(`File not sent. ${fileUnavailable}.`, { id: 'chat-file' });
            return;
        }
        if (draft.length + pastedText.length > 500) {
            toast.error('Message truncated to 500 characters', { id: 'chat-limit' });
        }
    };

    const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.currentTarget.files?.[0];
        if (!file) return;

        if (file.size > maxFileSize) {
            toast.error(`File is too large. Maximum size is ${Math.round(maxFileSize / (1024 * 1024))} MB.`, { id: 'chat-file' });
            e.currentTarget.value = '';
            return;
        }

        if (isBlockedFileType(file.name)) {
            toast.error('This file type is not allowed for security reasons.', { id: 'chat-file' });
            e.currentTarget.value = '';
            return;
        }

        if (onSendFile) onSendFile(file);
        // The last one left while the file was being chosen.
        else if (fileUnavailable) toast.error(`File not sent. ${fileUnavailable}.`, { id: 'chat-file' });
        e.currentTarget.value = '';
    }, [maxFileSize, onSendFile, fileUnavailable]);

    // Cleanup typing timeout on unmount
    React.useEffect(() => {
        return () => {
            if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
        };
    }, []);

    const remaining = 500 - draft.length;

    return (
        <div className={`
            relative shrink-0 border-t py-3 ${className}
            bg-surface border-line-subtle
        `}>
            {/* Slash commands: above the box and any reply / edit banner */}
            {suggestions.length > 0 && (
                <div className="absolute bottom-full left-3 right-3 max-w-3xl mx-auto mb-2 rounded-2xl overflow-hidden bg-surface border border-line-subtle shadow-xl z-20" role="listbox" aria-label="Commands">
                    {suggestions.map((c, i) => {
                        const meta = CARDS[c.kind];
                        const Icon = meta.icon;
                        return (
                            <button
                                key={c.name}
                                type="button"
                                role="option"
                                aria-selected={i === pick}
                                onMouseDown={e => e.preventDefault()}
                                onMouseEnter={() => setSelected(i)}
                                onClick={() => runCommand(c)}
                                className={`w-full flex items-center gap-3 px-4 py-2 text-left transition-colors ${i === pick ? 'bg-tint-strong' : ''}`}
                            >
                                <Icon className="w-4 h-4 text-primary shrink-0" />
                                <span className="text-sm font-bold shrink-0">
                                    <span className="text-text-main">/{c.name.slice(0, typed?.length ?? 0)}</span>
                                    <span className="text-text-muted">{c.name.slice(typed?.length ?? 0)}</span>
                                </span>
                                <span className="text-xs text-text-muted truncate">{c.hint ?? meta.hint}</span>
                                {i === pick && <span className="ml-auto text-[11px] text-text-muted shrink-0">Enter</span>}
                            </button>
                        );
                    })}
                </div>
            )}
            {/* Members to mention */}
            {people.length > 0 && mention && (
                <div className="absolute bottom-full left-3 right-3 max-w-3xl mx-auto mb-2 rounded-2xl overflow-hidden bg-surface border border-line-subtle shadow-xl z-20" role="listbox" aria-label="Mention someone">
                    {people.map((m, i) => (
                        <button
                            key={m.id}
                            type="button"
                            role="option"
                            aria-selected={i === pick}
                            onMouseDown={e => e.preventDefault()}
                            onMouseEnter={() => setSelected(i)}
                            onClick={() => insertMention(m)}
                            className={`w-full flex items-center gap-3 px-4 py-2 text-left transition-colors ${i === pick ? 'bg-tint-strong' : ''}`}
                        >
                            <span className="w-6 h-6 rounded-full bg-primary/15 text-primary text-xs font-bold flex items-center justify-center shrink-0 uppercase">
                                {m.name.slice(0, 1)}
                            </span>
                            <span className="text-sm font-bold truncate">
                                <span className="text-text-main">@{m.name.slice(0, mention.query.length)}</span>
                                <span className="text-text-muted">{m.name.slice(mention.query.length)}</span>
                            </span>
                            {i === pick && <span className="ml-auto text-[11px] text-text-muted shrink-0">Enter</span>}
                        </button>
                    ))}
                </div>
            )}
            {/* Replying to / editing */}
            {compose && (
                <div className="flex items-center gap-2 mb-2 pl-3 pr-1 py-1.5 rounded-xl bg-tint">
                    {editing ? <Pencil className="w-3.5 h-3.5 text-primary shrink-0" /> : <Reply className="w-3.5 h-3.5 text-primary shrink-0" />}
                    <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-primary">
                            {editing ? 'Edit message' : `Replying to ${compose.msg.userId === currentUserId ? 'yourself' : compose.msg.name}`}
                        </p>
                        <p className="text-xs text-text-muted truncate">{previewText(compose.msg)}</p>
                    </div>
                    <button
                        type="button"
                        onClick={onCancelCompose}
                        aria-label={editing ? 'Cancel editing' : 'Cancel reply'}
                        title="Cancel (Esc)"
                        className="shrink-0 w-7 h-7 flex items-center justify-center rounded-full text-text-muted hover:text-text-main hover:bg-tint transition-colors"
                    >
                        <X className="w-3.5 h-3.5" />
                    </button>
                </div>
            )}
            <div className={`
                relative flex items-center gap-2 rounded-2xl border px-3 py-2 min-h-[40px] focus-within:border-primary/50 transition-colors
                bg-background border-line
            `}>

                {/* Hidden file input */}
                <input
                    ref={fileInputRef}
                    type="file"
                    className="hidden"
                    onChange={handleFileSelect}
                />

                {/* + : poll, file */}
                {plusItems.length > 0 && !editing && (
                    <div ref={plusRef} className="relative shrink-0">
                        <button
                            type="button"
                            onClick={() => setPlusOpen(o => !o)}
                            disabled={!connected}
                            aria-label="Add a poll, card or file"
                            aria-expanded={plusOpen}
                            title="Poll, event, checklist, file …"
                            className={`
                                w-8 h-8 flex items-center justify-center rounded-xl
                                text-text-muted hover:text-primary hover:bg-tint
                                disabled:opacity-30 disabled:cursor-not-allowed
                                transition-all duration-150 ${plusOpen ? 'text-primary bg-tint rotate-45' : ''}
                            `}
                        >
                            <Plus className="w-4 h-4" />
                        </button>
                        {plusOpen && (
                            <div className="absolute bottom-full -left-1 mb-3 w-72 rounded-2xl overflow-hidden bg-surface border border-line-subtle shadow-2xl z-20 animate-pop-in py-1" role="menu">
                                {plusItems.map(item => {
                                    const Icon = item.icon;
                                    return (
                                        <button
                                            key={item.label}
                                            type="button"
                                            role="menuitem"
                                            disabled={item.disabled}
                                            aria-disabled={item.disabled}
                                            onClick={() => {
                                                setPlusOpen(false);
                                                item.run();
                                            }}
                                            className="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-tint transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                                        >
                                            <span className="w-8 h-8 shrink-0 flex items-center justify-center rounded-full bg-primary/15 text-primary">
                                                <Icon className="w-4 h-4" />
                                            </span>
                                            <span className="min-w-0">
                                                <span className="block text-sm font-medium text-text-main">{item.label}</span>
                                                <span className="block text-xs text-text-muted truncate">{item.hint}</span>
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}

                <textarea
                    ref={textareaRef}
                    rows={1}
                    value={draft}
                    onChange={handleTextareaChange}
                    onKeyDown={handleKeyDown}
                    onSelect={e => setCaret(e.currentTarget.selectionStart ?? 0)}
                    onPaste={handlePaste}
                    placeholder={connected ? 'Send a message…' : 'Connecting…'}
                    disabled={!connected}
                    className="
                        flex-1 resize-none bg-transparent text-sm text-text-main
                        outline-none leading-relaxed overflow-y-auto
                        placeholder:text-text-muted disabled:opacity-50
                    "
                    style={{ scrollbarWidth: 'none', maxHeight: `${MAX_HEIGHT_PX}px` }}
                />
                <button
                    onClick={handleSend}
                    disabled={!draft.trim() || !connected}
                    aria-label={editing ? 'Save changes' : 'Send message'}
                    title={editing ? 'Save changes' : undefined}
                    className="
                        shrink-0 w-8 h-8 flex items-center justify-center rounded-xl
                        bg-primary text-white
                        hover:brightness-90 active:scale-95
                        disabled:opacity-30 disabled:cursor-not-allowed
                        transition-all duration-150
                    "
                >
                    {editing ? <Check className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
                </button>
            </div>
            {/* Character counter — only show when nearing limit */}
            {remaining <= 100 && (
                <p className={`text-right text-xs mt-1 pr-1 ${remaining <= 20 ? 'text-primary' : 'text-text-muted'}`}>
                    {remaining} remaining
                </p>
            )}
        </div>
    );
}
